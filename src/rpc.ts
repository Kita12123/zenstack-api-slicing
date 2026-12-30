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
    const procedures = new Set<PropertyKey>(slicing.includedProcedures ?? []);
    const procedureGuard = definePlugin(schema, {
        id: 'zenstack-api-slicing-procedures',
        async onProcedure({ input, proceed }) {
            // Only the args envelope belongs to the caller. The client comes from the server.
            if (input && Object.keys(input).some(key => key !== 'args')) {
                throw new ORMError(ORMErrorReason.INVALID_INPUT, 'Unexpected procedure input');
            }
            return proceed(input);
        },
    });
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
            const isProcedure = parts[0] === '$procs';
            const allowed = isProcedure
                ? procedures.has(parts[1]) && Object.hasOwn(schema.procedures ?? {}, parts[1])
                : routes.has(parts.join('/'));
            if (parts.length !== 2 || !allowed) {
                return { status: 403, body: { error: { message: 'Operation not exposed' } } };
            }
            const db = request.client;
            // Trusted procedure handlers use the request's internal client and its policies.
            if (isProcedure) {
                return handler.handleRequest({ ...request, client: db.$use(procedureGuard) });
            }
            const options: typeof db.$options = { ...db.$options, slicing };
            const client = db.$setOptions(options).$use(guard);
            return handler.handleRequest({ ...request, client });
        },
    };
}
