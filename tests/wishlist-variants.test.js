'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sharedScript = fs.readFileSync(path.join(__dirname, '..', 'js', 'shared.js'), 'utf8');
const productsScript = fs.readFileSync(path.join(__dirname, '..', 'js', 'tv2-products.js'), 'utf8');
const wishlistHtml = fs.readFileSync(path.join(__dirname, '..', 'wishlist.html'), 'utf8');
const wishlistPageScript = [...wishlistHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];

test('favoriting a selected product variant preserves size and color when adding it to cart', () => {
  const values = new Map([
    ['sportzone_products', JSON.stringify([{
      id: 2010,
      name: 'Giày chạy bộ Run Active Pro',
      price: 2269500,
      oldPrice: 4539000,
      badge: '-50%',
      image: 'assets/products/featured-running-shoe.png',
      sizes: ['41', '42'],
      colors: ['Đen', 'Xanh'],
      stock: 15,
    }])],
    ['sz_wishlist', '[]'],
  ]);
  const localStorage = {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  const readyCallbacks = [];
  const sizeOption = { dataset: { size: '42' }, addEventListener() {} };
  const colorOption = { textContent: 'Đen', addEventListener() {} };
  const wishlistIcon = { className: '' };
  const wishlistButton = {
    addEventListener(event, callback) {
      if (event === 'click') this.onClick = callback;
    },
    classList: {
      active: false,
      toggle(_className, force) {
        this.active = force;
      },
    },
    querySelector() { return wishlistIcon; },
  };
  const elements = {
    'product-detail': { innerHTML: '' },
    'detail-breadcrumb': { textContent: '' },
    'detail-qty': { value: '1' },
    'detail-wishlist': wishlistButton,
  };
  const document = {
    baseURI: 'https://sportzone.test/',
    readyState: 'loading',
    title: '',
    addEventListener(event, callback) {
      if (event === 'DOMContentLoaded') readyCallbacks.push(callback);
    },
    getElementById(id) {
      return elements[id] || null;
    },
    querySelectorAll(selector) {
      if (selector === '.option-btn[data-size]') return [sizeOption];
      if (selector === '.color-options .option-btn') return [colorOption];
      return [];
    },
    querySelector(selector) {
      if (selector === '.size-options .option-btn.active') return sizeOption;
      if (selector === '.color-options .option-btn.active') return colorOption;
      return null;
    },
  };
  const context = {
    URL,
    URLSearchParams,
    Intl,
    Date,
    console: { error() {}, log() {}, warn() {} },
    localStorage,
    location: { search: '?id=2010' },
    document,
    window: {
      location: { pathname: '/product-detail.html', search: '?id=2010' },
      addEventListener() {},
      dispatchEvent() {},
    },
  };

  vm.createContext(context);
  vm.runInContext(sharedScript, context);
  vm.runInContext(productsScript, context);
  context.Auth.showToast = () => {};
  readyCallbacks[readyCallbacks.length - 1]();
  wishlistButton.onClick({ currentTarget: wishlistButton });

  assert.equal(wishlistButton.classList.active, true);
  assert.equal(wishlistIcon.className, 'fas fa-heart');
  const wishedProduct = JSON.parse(localStorage.getItem('sz_wishlist'))
    .find(product => String(product.id) === '2010');
  assert.equal(wishedProduct.selectedSize, '42');
  assert.equal(wishedProduct.selectedColor, 'Đen');

  vm.runInContext('Cart.addItem(Wishlist.getItems().find(product => String(product.id) === "2010"))', context);
  const cartItem = JSON.parse(localStorage.getItem('sportzone_cart'))[0];
  assert.equal(cartItem.size, '42');
  assert.equal(cartItem.color, 'Đen');

  wishlistButton.onClick({ currentTarget: wishlistButton });
  assert.equal(wishlistButton.classList.active, false);
  assert.equal(wishlistIcon.className, 'far fa-heart');
  assert.equal(
    vm.runInContext('Wishlist.getItems().filter(product => String(product.id) === "2010").length', context),
    0
  );
});

test('wishlist cards show the saved variant and formatted VND prices', () => {
  const grid = {
    style: {},
    innerHTML: '',
    querySelectorAll() { return []; },
  };
  const elements = {
    'wishlist-grid': grid,
    'wishlist-empty': { style: {} },
    'wishlist-sub-text': { textContent: '', innerHTML: '' },
    'wishlist-actions-bar': { style: {} },
  };
  const context = {
    Intl,
    Wishlist: {
      getItems() {
        return [{
          id: 3,
          name: 'Áo chạy bộ Dry Feel nam',
          brand: 'Kalenji',
          price: 249000,
          oldPrice: 399000,
          selectedSize: 'M',
          selectedColor: 'Đen',
        }];
      },
    },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById(id) { return elements[id]; },
    },
  };

  vm.createContext(context);
  vm.runInContext(wishlistPageScript, context);
  vm.runInContext('renderWishlist()', context);

  assert.match(grid.innerHTML, /Size: M/);
  assert.match(grid.innerHTML, /Màu: Đen/);
  assert.match(grid.innerHTML, /249\.000/);
  assert.match(grid.innerHTML, /399\.000/);
  assert.match(grid.innerHTML, /₫/);
});
