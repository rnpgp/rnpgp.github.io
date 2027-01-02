import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryFor, docParagraphs, groupCApi, parseCApi } from '../src/lib/c-api.mjs';

const SAMPLE = `/*-
 * Copyright header, not API documentation.
 */
typedef uint32_t rnp_result_t;

/** Return a constant string. */
RNP_API const char *rnp_result_to_string(rnp_result_t result);

/**
 * @brief Create a key.
 *
 * The operation must be executed afterwards.
 * @param op pointer to the operation.
 * @return RNP_SUCCESS on success.
 */
RNP_API rnp_result_t rnp_op_generate_create(rnp_op_generate_t *op,
                                            rnp_ffi_t          ffi,
                                            const char *       alg);

/** Verify a detached signature. */
RNP_API rnp_result_t rnp_op_verify_detached_create(rnp_op_verify_t *op,
                                                   rnp_ffi_t        ffi,
                                                   rnp_input_t      input,
                                                   rnp_input_t      signature);

/** Maximum number accepted. */
#define RNP_VERIFY_BATCH_MAX 1024U

/** Count keys. */
RNP_API rnp_result_t rnp_get_public_key_count(rnp_ffi_t ffi, size_t *count);

/** A future batch API. */
RNP_API rnp_result_t rnp_verify_detached_batch(rnp_ffi_t                 ffi,
                                               const uint8_t            *data,
                                               size_t                    data_len);
`;

test('parseCApi extracts declarations and their documentation', () => {
  const entries = parseCApi(SAMPLE);
  assert.deepEqual(
    entries.map((e) => e.name),
    [
      'rnp_result_to_string',
      'rnp_op_generate_create',
      'rnp_op_verify_detached_create',
      'rnp_get_public_key_count',
      'rnp_verify_detached_batch',
    ],
  );

  const gen = entries.find((e) => e.name === 'rnp_op_generate_create');
  assert.match(gen.signature, /^RNP_API rnp_result_t rnp_op_generate_create\(/);
  assert.match(gen.signature, /const char \* alg\);/);
  assert.equal(
    gen.doc,
    '@brief Create a key.\n\nThe operation must be executed afterwards.\n@param op pointer to the operation.\n@return RNP_SUCCESS on success.',
  );

  assert.equal(
    entries.find((e) => e.name === 'rnp_result_to_string').doc,
    'Return a constant string.',
  );
  assert.ok(!entries.some((e) => e.doc.includes('Copyright header')));
});

test('groupCApi assigns API families in display order', () => {
  const groups = groupCApi(parseCApi(SAMPLE));
  const byId = Object.fromEntries(groups.map((g) => [g.id, g.functions.map((f) => f.name)]));
  assert.deepEqual(byId.ffi, ['rnp_result_to_string']);
  assert.deepEqual(byId.keys, ['rnp_get_public_key_count']);
  assert.deepEqual(byId.keygen, ['rnp_op_generate_create']);
  assert.deepEqual(byId.verify, ['rnp_op_verify_detached_create', 'rnp_verify_detached_batch']);
  assert.equal(categoryFor('rnp_is_fips_mode_enabled').id, 'security');
});

test('docParagraphs splits documentation into paragraphs', () => {
  assert.deepEqual(docParagraphs('First paragraph.\nStill first.\n\nSecond paragraph.'), [
    'First paragraph.\nStill first.',
    'Second paragraph.',
  ]);
  assert.deepEqual(docParagraphs(''), []);
});
