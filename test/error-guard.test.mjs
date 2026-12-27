import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MlflowError, isMlflowError,
} from 'mlflow-typescript/errors';
import { isMlflowError as fromRoot } from 'mlflow-typescript';

test('isMlflowError matches the public class and errorCode', () => {
  assert.equal(fromRoot, isMlflowError);
  const error = new MlflowError(
    'Run missing', { errorCode: 'RESOURCE_DOES_NOT_EXIST' },
  );
  assert.ok(isMlflowError(error));
  assert.ok(isMlflowError(error, 'RESOURCE_DOES_NOT_EXIST'));
  assert.ok(isMlflowError(error, 'different', 'RESOURCE_DOES_NOT_EXIST'));
  assert.equal(isMlflowError(error, 'different'), false);
  assert.equal(isMlflowError({ errorCode: 'RESOURCE_DOES_NOT_EXIST' }), false);
  assert.equal(isMlflowError(null), false);
});
