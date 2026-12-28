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
    CREATE TABLE "Order" (id INTEGER PRIMARY KEY, productId INTEGER, tenant INTEGER);
    CREATE TABLE AuditLog (id INTEGER PRIMARY KEY, productId INTEGER);
    CREATE TABLE Internal (id INTEGER PRIMARY KEY);
    INSERT INTO Product VALUES (1,'test');
    INSERT INTO "Order" VALUES (1,1,1),(2,1,2);
    INSERT INTO AuditLog VALUES (1,1);
`);
const db = new ZenStackClient(schema, { dialect: new SqliteDialect({ database }), procedures: { secret: async () => 'secret' } })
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
    // @ts-expect-error default deny
    assert.equal(client.internal, undefined);
});

test('RPC preserves tenant policy and leaves internal writes available', async () => {
    const response = await rpc('order/findMany');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: [{ id: 1, productId: 1, tenant: 1 }] });
    const update = { where: { id: 1 }, data: { tenant: 1 } };
    assert.equal((await rpc('order/update', 'PUT', update)).status, 403);
    assert.equal((await db.order.update(update)).id, 1);
    assert.equal((await rpc('product/create', 'POST', { data: { id: 2, name: 'new' } })).status, 201);
});

test('non-public routes are denied before dispatch', async () => {
    for (const route of ['auditLog/findMany', 'internal/findMany', '$procs/secret', 'product/$queryRaw', 'product/unknown']) {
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
