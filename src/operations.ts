const groups = {
    read: ['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'exists'],
    create: ['create', 'createMany', 'createManyAndReturn'],
    update: ['update', 'updateMany', 'updateManyAndReturn'],
    delete: ['delete', 'deleteMany'],
} as const;

type Crud = keyof typeof groups;
const crud = Object.keys(groups) as Crud[];

export function operations(model: string, value?: string): string[] {
    if (value === undefined || value.trim() === 'none') return [];
    const tokens = value.trim() === 'all' ? crud : value.split(',').map(s => s.trim());
    const allowed = new Set<string>();
    for (const token of tokens) {
        if (!token || !Object.hasOwn(groups, token) || allowed.has(token)) {
            throw new Error(`${model}: invalid @@api(${JSON.stringify(value)}). Use unique CRUD names (create, read, update, delete), or all/none alone.`);
        }
        allowed.add(token);
    }
    const result: string[] = crud.filter(key => allowed.has(key)).flatMap(key => groups[key]);
    if (allowed.has('create') && allowed.has('update')) result.push('upsert');
    return result;
}
