import { definePlugin, ORMError, ORMErrorReason, type SlicingOptions } from '@zenstackhq/orm';
import type { SchemaDef } from '@zenstackhq/schema';
import type { RPCApiHandler } from '@zenstackhq/server/api';

// Check decoded query arguments, including filters, nested writes and relation counts.
// Deliberately conservative: a JSON property matching a relation is also rejected.
function checkArgs(value: unknown, relations: Set<string>, parent?: string, depth = 0): void {
    if (!value || typeof value !== 'object') return;
    if (depth > 64) throw new ORMError(ORMErrorReason.INVALID_INPUT, 'Query nesting too deep');
    for (const [key, child] of Object.entries(value)) {
        if (relations.has(key) || (key === '_count' && (parent === 'select' || parent === 'include'))) {
            throw new ORMError(ORMErrorReason.INVALID_INPUT, 'Relations are disabled on the public API');
        }
        checkArgs(child, relations, key, depth + 1);
    }
}

export function publicRpc<S extends SchemaDef>(handler: RPCApiHandler<S>, slicing: SlicingOptions<S>): Pick<RPCApiHandler<S>, 'schema' | 'log' | 'handleRequest'> {
    const models: Record<string, { includedOperations?: readonly string[] } | undefined> = slicing.models ?? {};
    const routes = new Set<string>();
    for (const name of slicing.includedModels ?? []) {
        const key = name[0].toLowerCase() + name.slice(1);
        for (const op of models[key]?.includedOperations ?? []) routes.add(key + '/' + op);
    }
    const schema = handler.schema;
    const relations = new Map(Object.entries(schema.models).map(([name, model]) => [
        name, new Set(Object.values(model.fields).filter(f => f.relation).map(f => f.name)),
    ]));
    const guard = definePlugin(schema, {
        id: 'zenstack-api-slicing',
        async onQuery({ model, args, proceed }) {
            const fields = relations.get(model);
            if (fields?.size) checkArgs(args, fields);
            return proceed(args);
        },
    });

    return {
        schema,
        log: handler.log,
        async handleRequest(request: Parameters<typeof handler.handleRequest>[0]) {
            const parts = request.path.split('/').filter(Boolean);
            // Reject non-CRUD routes (including transactions and procedures) before dispatch.
            if (parts.length !== 2 || !routes.has(parts.join('/'))) {
                return { status: 403, body: { error: { message: 'Operation not exposed' } } };
            }
            const db = request.client;
            const options: typeof db.$options = { ...db.$options, slicing };
            const client = db.$setOptions(options).$use(guard);
            return handler.handleRequest({ ...request, client });
        },
    };
}
