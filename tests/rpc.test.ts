import { publicRpc } from 'zenstack-api-slicing/rpc';
import Database from 'better-sqlite3';
import { ZenStackClient } from '@zenstackhq/orm';
import { SqliteDialect } from '@zenstackhq/orm/dialects/sqlite';
import { PolicyPlugin } from '@zenstackhq/plugin-policy';
import { RPCApiHandler } from '@zenstackhq/server/api';
import { schema } from './generated/schema.js';
import { apiSlicing } from './generated/api-slicing.generated.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { createHonoHandler } from '@zenstackhq/server/hono';

const database = new Database(':memory:');
database.exec(`
    CREATE TABLE Product (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE "Order" (id INTEGER PRIMARY KEY, productId INTEGER, tenant INTEGER, confirmed BOOLEAN DEFAULT 0);
    CREATE TABLE AuditLog (id INTEGER PRIMARY KEY, productId INTEGER);
    CREATE TABLE DefaultItem (id INTEGER PRIMARY KEY);
    INSERT INTO Product VALUES (1,'test');
    INSERT INTO "Order" (id, productId, tenant) VALUES (1,1,1),(2,1,2);
    INSERT INTO AuditLog VALUES (1,1);
`);
const db = new ZenStackClient(schema, {
    dialect: new SqliteDialect({ database }),
    procedures: {
        secret: async () => 'secret',
        orderCount: ({ client }) => client.order.count(),
        confirmOrder: async ({ client, args }) => {
            const result = await client.order.updateMany({
                where: { id: args.id, confirmed: false },
                data: { confirmed: true },
            });
            return result.count;
        },
    },
})
    .$use(new PolicyPlugin()).$setAuth({ id: 1 });
const client = db.$setOptions({ ...db.$options, slicing: apiSlicing });

const app = new Hono();
app.all('/api/*', createHonoHandler({
    apiHandler: publicRpc(new RPCApiHandler({ schema }), apiSlicing),
    getClient: () => db,
}));

function rpc(path: string, method = 'GET', args: unknown = {}) {
    const json = JSON.stringify(args);
    const query = method === 'GET' ? '?q=' + encodeURIComponent(json) : '';
    return app.request('/api/' + path + query, { method, body: query ? undefined : json });
}

test('generated configuration narrows the client', () => {
    assert.equal(typeof client.order.findMany, 'function');
    // @ts-expect-error read only
    assert.equal(client.order.update, undefined);
    // @ts-expect-error private
    assert.equal(client.auditLog, undefined);
    assert.equal(typeof client.defaultItem.create, 'function');
    assert.equal(typeof client.$procs.confirmOrder, 'function');
    // @ts-expect-error internal procedure
    assert.equal(client.$procs.secret, undefined);
});

test('unannotated models expose CRUD operations', async () => {
    const created = await rpc('defaultItem/create', 'POST', { data: { id: 1 } });
    assert.equal(created.status, 201);
    assert.deepEqual(await (await rpc('defaultItem/findMany')).json(), { data: [{ id: 1 }] });
});

test('RPC preserves tenant policy and leaves internal writes available', async () => {
    const response = await rpc('order/findMany');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: [{ id: 1, productId: 1, tenant: 1, confirmed: false }] });
    const update = { where: { id: 1 }, data: { tenant: 1 } };
    assert.equal((await rpc('order/update', 'PUT', update)).status, 403);
    assert.equal((await db.order.update(update)).id, 1);
    assert.equal((await rpc('product/create', 'POST', { data: { id: 2, name: 'new' } })).status, 201);
});

test('public procedures use the internal client with the request tenant policy', async () => {
    assert.equal(await db.$procs.secret(), 'secret');
    assert.deepEqual(await (await rpc('$procs/orderCount')).json(), { data: 1 });
    for (const [id, count] of [[2, 0], [1, 1], [1, 0]]) {
        const response = await rpc('$procs/confirmOrder', 'POST', { args: { id } });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { data: count });
    }
    assert.equal((await db.order.findUniqueOrThrow({ where: { id: 1 } })).confirmed, true);
    assert.equal((await rpc('order/updateMany', 'PUT', { data: { confirmed: false } })).status, 403);
});

test('RPC denies unlisted procedures and validates HTTP methods and inputs', async () => {
    assert.equal((await rpc('$procs/unknown')).status, 403);
    assert.equal((await rpc('$procs/secret', 'POST')).status, 403);
    assert.equal((await rpc('$procs/confirmOrder')).status, 400);
    assert.equal((await rpc('$procs/orderCount', 'POST')).status, 400);
    assert.equal((await rpc('$procs/confirmOrder', 'POST', { args: { id: 'bad' } })).status, 422);
    assert.equal((await rpc('$procs/orderCount', 'GET', { client: {} })).status, 422);
});

test('non-public routes are denied before dispatch', async () => {
    for (const route of ['auditLog/findMany', '$procs/secret', 'product/$queryRaw', 'product/unknown']) {
        assert.equal((await rpc(route)).status, 403, route);
    }
    const ops = [
        { model: 'Product', op: 'delete', args: { where: { id: 1 } } },
        { model: 'Order', op: 'delete', args: { where: { id: 1 } } },
    ];
    assert.equal((await rpc('$transaction/sequential', 'POST', { ops })).status, 403);
    assert.ok(await db.product.findUnique({ where: { id: 1 } }));
});

test('relation reads and nested writes are rejected', async () => {
    for (const args of [
        { include: { logs: true } }, { select: { logs: true } }, { select: { _count: true } },
        { where: { logs: { some: {} } } }, { orderBy: { logs: { _count: 'asc' } } },
    ]) assert.equal((await rpc('product/findMany', 'GET', args)).status, 422);
    const args = { where: { id: 1 }, data: { orders: { deleteMany: {} } } };
    assert.equal((await rpc('product/update', 'PUT', args)).status, 422);
    assert.equal(await db.order.count(), 1);
});
