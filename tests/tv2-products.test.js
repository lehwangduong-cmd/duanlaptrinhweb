'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sharedScript = fs.readFileSync(path.join(__dirname, '..', 'js', 'shared.js'), 'utf8');
const productsScript = fs.readFileSync(path.join(__dirname, '..', 'js', 'tv2-products.js'), 'utf8');

function createProductsContext(products, search = '') {
  const values = new Map([['sportzone_products', JSON.stringify(products)]]);
  const localStorage = {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  const context = {
    URL,
    URLSearchParams,
    Intl,
    Date,
    console: { error() {}, log() {}, warn() {} },
    localStorage,
    location: { search },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById() { return null; },
      querySelectorAll() { return []; },
    },
    window: {
      location: { pathname: '/', search },
      addEventListener() {},
      dispatchEvent() {},
    },
  };

  vm.createContext(context);
  vm.runInContext(sharedScript, context);
  vm.runInContext(productsScript, context);
  return { context, localStorage };
}

test('legacy Run Active Pro data migrates to a real 50% discount', () => {
  const { context, localStorage } = createProductsContext([{
    id: 2010,
    name: 'Giày chạy bộ Run Active Pro',
    price: 3180000,
    oldPrice: 4539000,
    badge: '-30%',
    image: 'assets/products/featured-running-shoe.png',
  }]);

  const product = vm.runInContext('PRODUCTS.find(item => String(item.id) === "2010")', context);
  const storedProduct = JSON.parse(localStorage.getItem('sportzone_products'))
    .find(item => String(item.id) === '2010');

  assert.equal(product.price, 2269500);
  assert.equal(product.badge, '-50%');
  assert.equal((product.oldPrice - product.price) / product.oldPrice, 0.5);
  assert.equal(storedProduct.price, 2269500);
  assert.equal(storedProduct.badge, '-50%');
});

test('flash sale migration preserves an administrator-customized price', () => {
  const { context } = createProductsContext([{
    id: 2010,
    name: 'Giày chạy bộ Run Active Pro',
    price: 2500000,
    oldPrice: 4539000,
    badge: '-45%',
    image: 'assets/products/featured-running-shoe.png',
  }]);

  const product = vm.runInContext('PRODUCTS.find(item => String(item.id) === "2010")', context);

  assert.equal(product.price, 2500000);
  assert.equal(product.badge, '-45%');
});

test('flash sale results show the largest discount first by default', () => {
  const { context } = createProductsContext([{
    id: 2010,
    name: 'Giày chạy bộ Run Active Pro',
    price: 3180000,
    oldPrice: 4539000,
    badge: '-30%',
    image: 'assets/products/featured-running-shoe.png',
  }], '?sale=1');

  const firstProduct = vm.runInContext('filteredProducts()[0]', context);

  assert.equal(firstProduct.id, 2010);
  assert.equal(firstProduct.badge, '-50%');
});
