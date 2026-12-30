import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AllCrudOperations, AllReadOperations } from '@zenstackhq/orm';
import { operations } from '../src/operations.js';
import { apiSlicing } from './generated/api-slicing.generated.js';

test('CLI output includes only declared CRUD operations', () => {
    assert.deepEqual(apiSlicing.includedModels, ['Product', 'Order', 'DefaultItem']);
    assert.deepEqual(apiSlicing.includedProcedures, ['orderCount', 'confirmOrder']);
    assert.deepEqual(new Set(apiSlicing.models.product.includedOperations), new Set(AllCrudOperations));
    assert.deepEqual(new Set(apiSlicing.models.order.includedOperations), new Set(AllReadOperations));
    assert.deepEqual(operations('M'), operations('M', 'all'));
    assert.deepEqual(apiSlicing.models.defaultItem, apiSlicing.models.product);
    assert.deepEqual(operations('M', 'none'), []);
    assert.deepEqual(operations('M', 'delete'), ['delete', 'deleteMany']);
});

test('upsert requires create and update', () => {
    for (const value of ['create', 'update', 'create,read', 'read,update']) {
        assert.ok(!operations('M', value).includes('upsert'));
    }
    assert.ok(operations('M', 'update, create').includes('upsert'));
});

test('invalid declarations fail with model context', () => {
    for (const value of ['', ' ', 'read,', 'READ', 'unknown', 'read,read', 'none,update', 'all,delete', 'all,none', 'upsert']) {
        assert.throws(() => operations('M', value), /M: invalid @@api/);
    }
});
