'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const storefrontScript = fs.readFileSync(
  path.join(__dirname, '..', 'js', 'storefront-products.js'),
  'utf8'
);

function createStorefront(products) {
  const counts = ['Chạy bộ', 'Gym & Fitness'].map(category => ({
    dataset: { categoryCount: category },
    textContent: '',
  }));
  const listeners = new Map();
  const documentListeners = new Map();
  const storage = new Map([['sportzone_products', JSON.stringify(products)]]);
  const context = {
    URL,
    Intl,
    Map,
    String,
    JSON,
    Date,
    normalizeFlashSaleProducts: products => products,
    document: {
      addEventListener(name, callback) {
        documentListeners.set(name, callback);
      },
      querySelectorAll(selector) {
        return selector === '[data-category-count]' ? counts : [];
      },
      querySelector() {
        return null;
      },
      createElement() {
        return { innerHTML: '' };
      },
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
    },
    window: {
      addEventListener(name, callback) {
        listeners.set(name, callback);
      },
    },
    console: { error() {} },
  };
  vm.createContext(context);
  vm.runInContext(storefrontScript, context);
  documentListeners.get('DOMContentLoaded')();
  return { counts, listeners, storage };
}

test('homepage category counts match products and treat Gym aliases as one category', () => {
  const { counts } = createStorefront([
    { id: 1, category: 'Chạy bộ' },
    { id: 2, category: 'Gym' },
    { id: 3, category: 'Gym & Fitness' },
    { id: 4, category: 'Cầu lông' },
  ]);

  assert.deepEqual(counts.map(item => item.textContent), ['1 sản phẩm', '2 sản phẩm']);
});

test('homepage category counts refresh when admin changes the shared product list', () => {
  const { counts, listeners, storage } = createStorefront([{ id: 1, category: 'Gym' }]);

  storage.set('sportzone_products', JSON.stringify([
    { id: 1, category: 'Gym' },
    { id: 2, category: 'Gym' },
    { id: 3, category: 'Chạy bộ' },
  ]));
  listeners.get('storage')({ key: 'sportzone_products' });

  assert.deepEqual(counts.map(item => item.textContent), ['1 sản phẩm', '2 sản phẩm']);
});
