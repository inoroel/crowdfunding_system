const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateValor,
  validateTxid,
  validateNome,
  validateWhatsapp,
  validateCampanhaId,
  sanitizeString
} = require('../utils/validation');
const { generateTxid } = require('../utils/txid');

describe('utils/validation', () => {
  it('validates and rounds monetary values within bounds', () => {
    assert.equal(validateValor(10), 10);
    assert.equal(validateValor('10.555'), 10.56);
    assert.equal(validateValor(0.01), 0.01);
    assert.equal(validateValor(100000), 100000);
    assert.equal(validateValor(0), null);
    assert.equal(validateValor(-5), null);
    assert.equal(validateValor(100000.01), null);
    assert.equal(validateValor(Number.NaN), null);
    assert.equal(validateValor(Number.POSITIVE_INFINITY), null);
  });

  it('validates BACEN txid constraints (26-35 alphanumeric chars)', () => {
    assert.equal(validateTxid('a'.repeat(26)), true);
    assert.equal(validateTxid('A1'.repeat(17)), true);
    assert.equal(validateTxid('a'.repeat(25)), false);
    assert.equal(validateTxid('a'.repeat(36)), false);
    assert.equal(validateTxid('a'.repeat(26) + '-'), false);
    assert.equal(validateTxid(null), false);
  });

  it('validates donor names and rejects unsafe characters', () => {
    assert.equal(validateNome('  Maria   da Silva  '), 'Maria da Silva');
    assert.equal(validateNome("D'Ávila-Souza."), "D'Ávila-Souza.");
    assert.equal(validateNome('   '), null);
    assert.equal(validateNome('<script>alert(1)</script>'), null);
    assert.equal(validateNome('a'.repeat(256)), null);
  });

  it('normalizes and validates WhatsApp numbers', () => {
    assert.equal(validateWhatsapp('+55 (11) 99999-9999'.replace('+', '')), '5511999999999');
    assert.equal(validateWhatsapp('(11) 98765-4321'), '11987654321');
    assert.equal(validateWhatsapp('12345'), null);
    assert.equal(validateWhatsapp('1199999999a'), null);
  });

  it('validates campaign identifiers and sanitizes XSS fragments', () => {
    assert.equal(validateCampanhaId('palco-principal_01'), 'palco-principal_01');
    assert.equal(validateCampanhaId('bad cid!'), null);
    assert.equal(validateCampanhaId('a'.repeat(51)), null);
    assert.equal(sanitizeString('<img src=x onerror=alert(1)>javascript:x'), 'img src=x alert(1)x');
  });
});

describe('utils/txid', () => {
  it('generates valid 29-char alphanumeric txids for tricky campaign ids', () => {
    for (const cid of ['01', 'campanha-01', 'a_b', '---']) {
      const txid = generateTxid(cid);
      assert.equal(txid.length, 29);
      assert.equal(validateTxid(txid), true);
      assert.match(txid, /^solsticio[a-zA-Z0-9]{20}$/);
    }
  });

  it('produces unique txids across rapid generation', () => {
    const generated = new Set();
    for (let i = 0; i < 1000; i += 1) {
      generated.add(generateTxid('festival-2026'));
    }
    assert.equal(generated.size, 1000);
  });

  it('throws for invalid campaign ids', () => {
    assert.throws(() => generateTxid('bad cid!'));
  });
});
