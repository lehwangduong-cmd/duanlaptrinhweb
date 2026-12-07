'use strict';

(() => {
  const PRODUCTS_KEY = 'sportzone_products';
  const ORDERS_KEY = 'sportzone_orders';
  const SHOP_ORDERS_KEY = 'sz_orders';
  const MAX_PRODUCT_IMAGE_BYTES = 500 * 1024;
  const ORDER_STATUSES = [
    'Chờ xác nhận',
    'Đang xử lý',
    'Đang giao hàng',
    'Đã hoàn thành',
    'Đã hủy',
  ];
  const STOCK_WARNING_LEVEL = 5;
  const state = { products: [], orders: [], shopOrders: [], toastTimer: null };
  const revenueState = { period: 'day', buckets: [] };
  window.addEventListener('sz:cloud-products-sync-error', event => {
    const reason = event.detail?.code === 'resource-exhausted'
      ? 'Firebase đã vượt hạn mức'
      : 'kiểm tra kết nối hoặc quyền Firebase';
    showToast(`Đã lưu trên thiết bị nhưng chưa đồng bộ lên cloud; ${reason}.`);
  });
  const titles = {
    dashboard: 'Tổng quan',
    products: 'Sản phẩm & kho',
    orders: 'Đơn hàng',
    customers: 'Khách hàng',
    revenue: 'Doanh thu',
  };

  document.addEventListener('DOMContentLoaded', initialize);
  window.addEventListener('storage', handleStorageChange);
  window.addEventListener('sz:products-updated', event => {
    if (!Array.isArray(event.detail)) return;
    if (JSON.stringify(state.products) === JSON.stringify(event.detail)) return;
    state.products = event.detail;
    renderDashboard();
    renderProducts();
  });

  function initialize() {
    if (typeof Auth === 'undefined' || typeof Auth.isAdmin !== 'function' || !Auth.isAdmin()) {
      window.location.replace('../account.html');
      return;
    }

    const user = Auth.getCurrentUser();
    if (user?.fullName) setText('adminGreeting', `Xin chào, ${user.fullName}`);
    document.getElementById('adminLogout').addEventListener('click', logoutAdmin);
    initializeRevenueSearch();
    bindNavigation();
    bindProductForm();
    bindFilters();
    loadData();
    renderAll();
    restoreActiveView();

    if (window.SportZoneAPI && typeof window.SportZoneAPI.isBackendOnline === 'function') {
      window.SportZoneAPI.isBackendOnline().then(online => {
        if (!online) return;
        const badge = document.querySelector('.demo-badge');
        if (badge) {
          badge.innerHTML = '<span aria-hidden="true" style="color:#16a34a;">●</span> Kết nối SQLite + Cloud';
        }
      }).catch(() => {});
    }
  }

  function restoreActiveView() {
    const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '').trim() : '';
    const saved = sessionStorage.getItem('sz_admin_active_view');
    const target = (rawHash && Object.prototype.hasOwnProperty.call(titles, rawHash))
      ? rawHash
      : ((saved && Object.prototype.hasOwnProperty.call(titles, saved)) ? saved : 'dashboard');

    if (target && target !== 'dashboard') {
      showView(target, false);
    }
  }

  function bindNavigation() {
    document.querySelectorAll('[data-view]').forEach(button => {
      button.addEventListener('click', () => showView(button.dataset.view));
    });
    document.querySelectorAll('[data-open-view]').forEach(button => {
      button.addEventListener('click', () => showView(button.dataset.openView));
    });
    window.addEventListener('hashchange', () => {
      const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '').trim() : '';
      if (rawHash && Object.prototype.hasOwnProperty.call(titles, rawHash)) {
        showView(rawHash, false);
      }
    });
  }

  function bindFilters() {
    document.getElementById('productSearch').addEventListener('input', renderProducts);
    document.getElementById('stockFilter').addEventListener('change', renderProducts);
    document.getElementById('orderSearch').addEventListener('input', renderOrders);
    document.getElementById('orderStatusFilter').addEventListener('change', renderOrders);
    document.getElementById('customerSearch').addEventListener('input', renderCustomers);
    document.getElementById('revenuePeriod').addEventListener('change', updateRevenueSearchFields);
    document.getElementById('searchRevenue').addEventListener('click', renderRevenue);

    document.getElementById('addProductButton').addEventListener('click', () => openProductDialog());
    document.getElementById('productsTable').addEventListener('click', handleProductAction);
    document.getElementById('ordersTable').addEventListener('change', handleOrderStatusChange);

    document.querySelectorAll('[data-close-dialog]').forEach(button => {
      button.addEventListener('click', () => button.closest('dialog').close());
    });
  }

  function bindProductForm() {
    document.getElementById('productForm').addEventListener('submit', saveProduct);
    document.getElementById('productImage').addEventListener('change', event => {
      const file = event.target.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        showToast('Vui lòng chọn tệp hình ảnh.');
        event.target.value = '';
      } else if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
        showToast('Ảnh quá lớn. Vui lòng chọn ảnh tối đa 500 KB.');
        event.target.value = '';
      }
    });
  }

  function loadData() {
    const warnings = [];
    state.products = readArray(PRODUCTS_KEY, 'sản phẩm', warnings);
    try {
      const serializedProducts = JSON.stringify(state.products);
      if (localStorage.getItem(PRODUCTS_KEY) !== serializedProducts) {
        localStorage.setItem(PRODUCTS_KEY, serializedProducts);
      }
    } catch (error) {
      console.error('[Admin] Không thể dọn sản phẩm không có ảnh:', error);
      warnings.push('Không thể cập nhật danh sách sản phẩm đã lọc trên thiết bị.');
    }
    state.orders = readArray(ORDERS_KEY, 'đơn hàng', warnings);
    state.shopOrders = readArray(SHOP_ORDERS_KEY, 'đơn hàng cửa hàng', warnings);
    const notice = document.getElementById('storageNotice');
    notice.hidden = warnings.length === 0;
    notice.textContent = warnings.join(' ');
  }

  function readArray(key, label, warnings) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const value = JSON.parse(raw);
      if (!Array.isArray(value)) throw new Error(`Dữ liệu ${label} không phải danh sách.`);
      return value.filter(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        if (key !== PRODUCTS_KEY) return true;

        const image = String(item.image || '').trim();
        if (!image) return false;
        const imagePath = image.split(/[?#]/, 1)[0].toLowerCase();
        return !imagePath.endsWith('.svg') &&
          (/^https?:\/\//i.test(image) ||
            /^data:image\/(?!svg\+xml)/i.test(image) ||
            /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(imagePath));
      });
    } catch (error) {
      console.error(`[Admin] Không thể đọc ${label}:`, error);
      warnings.push(`Không thể đọc ${label}; hãy kiểm tra dữ liệu lưu trên trình duyệt.`);
      return [];
    }
  }

  function renderAll() {
    renderDashboard();
    renderProducts();
    renderOrders();
    renderCustomers();
    renderRevenue();
  }

  function showView(name, updateUrl = true) {
    if (!Object.prototype.hasOwnProperty.call(titles, name)) return;
    document.querySelectorAll('[data-view-panel]').forEach(panel => {
      const active = panel.dataset.viewPanel === name;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    });
    document.querySelectorAll('[data-view]').forEach(button => {
      const active = button.dataset.view === name;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    document.getElementById('pageTitle').textContent = titles[name];

    // Lưu lại tab hiện tại để khi F5 trang không bị quay về Tổng quan
    try {
      sessionStorage.setItem('sz_admin_active_view', name);
      if (updateUrl && window.location.hash !== '#' + name) {
        history.replaceState(null, '', '#' + name);
      }
    } catch (e) {}
  }

  function renderDashboard() {
    const customers = getCustomers();
    const delivered = getRevenueOrders();
    const revenue = delivered.reduce((sum, order) => sum + getRevenueOrderTotal(order), 0);
    const lowStock = state.products.filter(product => getStock(product) <= STOCK_WARNING_LEVEL);

    setText('statProducts', state.products.length);
    setText('statLowStock', `${lowStock.length} sản phẩm sắp hết hàng`);
    setText('statOrders', state.orders.length);
    setText('statPending', `${state.orders.filter(order => getOrderStatus(order) === 'Chờ xác nhận').length} đơn chờ xác nhận`);
    setText('statCustomers', customers.length);
    setText('statRevenue', formatCurrency(revenue));
    renderDashboardMonthlyChart();
    renderLowStock(lowStock);
    renderRecentOrders();
  }

  function renderLowStock(products) {
    const container = document.getElementById('lowStockList');
    container.replaceChildren();
    if (products.length === 0) {
      container.appendChild(createText('p', 'compact-empty', 'Chưa có sản phẩm hoặc kho đang đủ hàng.'));
      return;
    }
    products.slice(0, 5).forEach(product => {
      const row = createElement('div', 'compact-row');
      row.append(
        createText('strong', '', product.name || 'Sản phẩm chưa đặt tên'),
        createText('span', '', getStock(product) === 0 ? 'Hết hàng' : `Còn ${getStock(product)}`)
      );
      container.appendChild(row);
    });
  }

  function renderRecentOrders() {
    const container = document.getElementById('recentOrders');
    const orders = [...state.orders].sort((a, b) => getTimestamp(b) - getTimestamp(a)).slice(0, 5);
    container.replaceChildren();
    document.getElementById('recentOrdersEmpty').hidden = orders.length > 0;
    orders.forEach(order => {
      const row = document.createElement('tr');
      row.append(
        textCell(order.orderId || '—', true),
        textCell(order.customer?.fullName || 'Khách hàng'),
        textCell(formatDate(order.createdAt || order.timestamp)),
        textCell(formatCurrency(getOrderTotal(order))),
        statusCell(getOrderStatus(order))
      );
      container.appendChild(row);
    });
  }

  function renderProducts() {
    const container = document.getElementById('productsTable');
    const query = normalize(document.getElementById('productSearch').value);
    const filter = document.getElementById('stockFilter').value;
    const products = state.products.filter(product => {
      const matchesQuery = normalize(`${product.name || ''} ${product.category || ''} ${product.sku || ''} ${product.brand || ''}`).includes(query);
      const stock = getStock(product);
      const matchesStock = filter === 'all' ||
        (filter === 'low' && stock > 0 && stock <= STOCK_WARNING_LEVEL) ||
        (filter === 'out' && stock === 0);
      return matchesQuery && matchesStock;
    });
    container.replaceChildren();
    document.getElementById('productsEmpty').hidden = products.length > 0;

    products.forEach(product => {
      const row = document.createElement('tr');
      const nameCell = document.createElement('td');
      nameCell.appendChild(createText('span', 'table-primary', product.name || 'Sản phẩm chưa đặt tên'));
      nameCell.appendChild(createText('span', 'table-secondary', product.sku || 'Chưa có mã sản phẩm'));
      const stock = getStock(product);
      const stockCell = document.createElement('td');
      const stockText = createText('span', '', stock === 0 ? 'Hết hàng' : `${stock} sản phẩm`);
      if (stock === 0) stockText.classList.add('stock--out');
      else if (stock <= STOCK_WARNING_LEVEL) stockText.classList.add('stock--low');
      stockCell.appendChild(stockText);
      const actions = document.createElement('td');
      actions.className = 'row-actions';
      actions.append(
        actionButton('edit', product.id, 'Sửa', 'small-button'),
        actionButton('delete', product.id, 'Xóa', 'small-button small-button--danger')
      );
      row.append(
        nameCell,
        textCell(product.category || 'Khác'),
        textCell(formatCurrency(getProductPrice(product))),
        stockCell,
        actions
      );
      container.appendChild(row);
    });
  }

  function handleProductAction(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const product = state.products.find(item => String(item.id) === button.dataset.id);
    if (!product) {
      showToast('Không tìm thấy sản phẩm cần thao tác.');
      return;
    }
    if (button.dataset.action === 'edit') {
      openProductDialog(product);
      return;
    }
    if (button.dataset.action === 'delete' && window.confirm(`Xóa sản phẩm "${product.name || 'Sản phẩm'}"?`)) {
      const deleteId = String(button.dataset.id);
      try {
        const deletedRaw = localStorage.getItem('sz_deleted_product_ids');
        const deletedIds = deletedRaw ? JSON.parse(deletedRaw) : [];
        if (!deletedIds.includes(deleteId)) {
          deletedIds.push(deleteId);
          localStorage.setItem('sz_deleted_product_ids', JSON.stringify(deletedIds));
        }
      } catch (e) {}

      if (typeof window.SportZoneCloud !== 'undefined' && typeof window.SportZoneCloud.deleteProduct === 'function') {
        window.SportZoneCloud.deleteProduct(deleteId);
      }

      if (window.SportZoneAPI && typeof window.SportZoneAPI.deleteProduct === 'function') {
        window.SportZoneAPI.deleteProduct(deleteId).catch(() => {});
      }

      persistArray(PRODUCTS_KEY, state.products.filter(item => String(item.id) !== deleteId), 'Đã xóa sản phẩm.');
    }
  }

  function openProductDialog(product) {
    const form = document.getElementById('productForm');
    form.reset();
    document.getElementById('productId').value = product ? String(product.id) : '';
    document.getElementById('productName').value = product?.name || '';
    document.getElementById('productBrand').value = product?.brand || '';
    document.getElementById('productCategory').value = product?.category || '';
    document.getElementById('productPrice').value = product ? getProductPrice(product) : '';
    document.getElementById('productStock').value = product ? getStock(product) : '';
    document.getElementById('productSku').value = product?.sku || '';
    const sizesInput = document.getElementById('productSizes');
    if (sizesInput) sizesInput.value = Array.isArray(product?.sizes) ? product.sizes.join(', ') : '';
    const fileInput = document.getElementById('productImage');
    if (fileInput) fileInput.value = '';
    const descInput = document.getElementById('productDescription') || document.getElementById('productDesc');
    if (descInput) descInput.value = product?.description || '';
    document.getElementById('productDialogTitle').textContent = product ? 'Cập nhật sản phẩm' : 'Thêm sản phẩm';
    document.getElementById('productDialog').showModal();
  }

  async function saveProduct(event) {
    event.preventDefault();
    const submitButton = event.submitter;
    if (submitButton) submitButton.disabled = true;
    try {
      await saveProductChanges(event);
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  }

  async function saveProductChanges(event) {
    const id = document.getElementById('productId').value;
    const sku = document.getElementById('productSku').value.trim();
    const duplicateSku = sku && state.products.some(product =>
      String(product.id) !== id && normalize(product.sku || '') === normalize(sku)
    );
    if (duplicateSku) {
      showToast('Mã sản phẩm này đã được sử dụng.');
      document.getElementById('productSku').focus();
      return;
    }

    const name = document.getElementById('productName').value.trim();
    const category = document.getElementById('productCategory').value;
    const price = Number(document.getElementById('productPrice').value);
    const stock = Number(document.getElementById('productStock').value);
    const brand = document.getElementById('productBrand')?.value?.trim() || 'SportZone';
    const description = (document.getElementById('productDescription') || document.getElementById('productDesc'))?.value?.trim() || `${name} chính hãng chất lượng cao tại SportZone.`;

    const existingProduct = id
      ? state.products.find(item => String(item.id) === id)
      : null;

    const sizesVal = document.getElementById('productSizes')?.value || '';
    const sizes = [...new Set(
      sizesVal
        .split(',')
        .map(size => size.trim())
        .filter(Boolean)
    )];

    const imageFile = document.getElementById('productImage')?.files?.[0];
    if (imageFile && (!imageFile.type.startsWith('image/') || imageFile.size > MAX_PRODUCT_IMAGE_BYTES)) {
      showToast('Vui lòng chọn ảnh hợp lệ có dung lượng tối đa 500 KB.');
      return;
    }

    let image = existingProduct?.image || '';
    if (imageFile) {
      try {
        image = await readImageFile(imageFile);
      } catch (error) {
        console.error('[Admin] Không thể đọc ảnh sản phẩm:', error);
        showToast('Không thể đọc ảnh đã chọn. Vui lòng thử lại.');
        return;
      }
    }
    if (!name || !category || !Number.isFinite(price) || price <= 0 ||
      !Number.isInteger(stock) || stock < 0) {
      showToast('Vui lòng kiểm tra thông tin sản phẩm.');
      return;
    }

    const numericId = id ? (isNaN(Number(id)) ? id : Number(id)) : Date.now();

    const product = {
      ...(existingProduct || {}),
      id: numericId,
      name,
      category,
      brand,
      price,
      oldPrice: 0,
      stock,
      sku,
      image,
      description,
      rating: (existingProduct && existingProduct.rating !== undefined) ? existingProduct.rating : 5.0,
      reviews: (existingProduct && existingProduct.reviews !== undefined) ? existingProduct.reviews : 0,
      badge: existingProduct?.badge && !/^-\d+%$/.test(existingProduct.badge) ? existingProduct.badge : 'Mới',
      sizes: sizes.length ? sizes : (existingProduct?.sizes || ['Free size']),
      colors: existingProduct?.colors || ['Mặc định'],
      createdAt: existingProduct?.createdAt || new Date().toISOString()
    };

    const next = id
      ? state.products.map(item => String(item.id) === String(id) ? product : item)
      : [product, ...state.products];

    if (persistArray(PRODUCTS_KEY, next, id ? 'Đã cập nhật sản phẩm.' : 'Đã thêm sản phẩm thành công.')) {
      try {
        const deletedRaw = localStorage.getItem('sz_deleted_product_ids');
        if (deletedRaw) {
          const deletedIds = JSON.parse(deletedRaw);
          if (Array.isArray(deletedIds) && deletedIds.includes(String(product.id))) {
            localStorage.setItem(
              'sz_deleted_product_ids',
              JSON.stringify(deletedIds.filter(itemId => String(itemId) !== String(product.id)))
            );
          }
        }
      } catch (e) {}
      if (typeof window.SportZoneCloud !== 'undefined' && typeof window.SportZoneCloud.syncSingleProduct === 'function') {
        window.SportZoneCloud.syncSingleProduct(product);
      }
      if (window.SportZoneAPI) {
        const apiCall = id
          ? window.SportZoneAPI.updateProduct(product.id, product)
          : window.SportZoneAPI.createProduct(product);
        if (apiCall && typeof apiCall.catch === 'function') {
          apiCall.catch(() => {});
        }
      }
      document.getElementById('productDialog').close();
      event.target.reset();
    }
  }

  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('Tệp ảnh không thể chuyển thành dữ liệu.'));
      }, { once: true });
      reader.addEventListener('error', () => {
        reject(reader.error || new Error('Không thể đọc tệp ảnh.'));
      }, { once: true });
      reader.readAsDataURL(file);
    });
  }

  function renderOrders() {
    const container = document.getElementById('ordersTable');
    const query = normalize(document.getElementById('orderSearch').value);
    const statusFilter = document.getElementById('orderStatusFilter').value;
    const orders = state.orders
      .map((order, index) => ({ order, index }))
      .filter(({ order }) => {
        const customer = order.customer || {};
        const searchable = normalize([
          order.orderId,
          customer.fullName,
          customer.email,
          customer.phone,
        ].join(' '));
        return searchable.includes(query) && (statusFilter === 'all' || getOrderStatus(order) === statusFilter);
      })
      .sort((a, b) => getTimestamp(b.order) - getTimestamp(a.order));
    container.replaceChildren();
    document.getElementById('ordersEmpty').hidden = orders.length > 0;

    orders.forEach(({ order, index }) => {
      const row = document.createElement('tr');
      const items = Array.isArray(order.items) ? order.items : [];
      const itemSummary = items.length
        ? `${items.length} loại · ${items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} sản phẩm`
        : 'Không có thông tin';
      const status = document.createElement('td');
      const select = document.createElement('select');
      const currentStatus = getOrderStatus(order);
      select.dataset.orderIndex = String(index);
      select.className = `order-status-select order-status-select--${getOrderStatusClass(currentStatus)}`;
      select.setAttribute('aria-label', `Cập nhật trạng thái đơn ${order.orderId || ''}`);
      if (!ORDER_STATUSES.includes(currentStatus)) {
        const unknownOption = document.createElement('option');
        unknownOption.value = currentStatus;
        unknownOption.textContent = `Khác: ${currentStatus}`;
        unknownOption.selected = true;
        select.appendChild(unknownOption);
      }
      ORDER_STATUSES.forEach(value => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        option.selected = value === currentStatus;
        select.appendChild(option);
      });
      status.appendChild(select);
      row.append(
        textCell(order.orderId || '—', true),
        textCell(order.customer?.fullName || 'Khách hàng'),
        textCell(formatDate(order.createdAt || order.timestamp)),
        textCell(itemSummary),
        textCell(formatCurrency(getOrderTotal(order))),
        status
      );
      container.appendChild(row);
    });
  }

  function restoreCancelledOrderStock(order) {
    const status = String(order?.status || order?.statusCode || '').toLowerCase();
    if (status.includes('hủy') || status === 'cancelled' || status === 'canceled') return false;

    try {
      const rawProducts = localStorage.getItem(PRODUCTS_KEY);
      if (!rawProducts) return false;
      const products = JSON.parse(rawProducts);
      if (!Array.isArray(products)) return false;
      const quantities = new Map();
      (order.items || []).forEach(item => {
        const productId = item?.id ?? item?.productId;
        if (productId === undefined || productId === null || productId === '') return;
        const quantity = Math.max(1, parseInt(item.quantity) || 1);
        const key = String(productId);
        quantities.set(key, (quantities.get(key) || 0) + quantity);
      });
      const updated = products.map(product => {
        const quantity = quantities.get(String(product.id));
        if (!quantity) return product;
        const stock = Number(product.stock);
        return Number.isFinite(stock) ? { ...product, stock: stock + quantity } : product;
      });
      localStorage.setItem(PRODUCTS_KEY, JSON.stringify(updated));
      return true;
    } catch (error) {
      console.error('[Admin] Không thể hoàn tồn kho khi hủy đơn:', error);
      return false;
    }
  }

  async function handleOrderStatusChange(event) {
    const select = event.target.closest('select[data-order-index]');
    if (!select) return;
    const index = Number(select.dataset.orderIndex);
    const status = select.value;
    if (!Number.isInteger(index) || !state.orders[index] || !ORDER_STATUSES.includes(status)) {
      showToast('Không thể cập nhật trạng thái đơn hàng.');
      renderOrders();
      return;
    }
    const updated = state.orders.map((order, orderIndex) => {
      if (orderIndex !== index) return order;
      const next = { ...order, status };
      if (status === 'Đã hủy' && !next.cancelledAt) next.cancelledAt = new Date().toISOString();
      if (status !== 'Đã hủy') delete next.cancelledAt;
      return next;
    });
    if (status === 'Đã hủy') {
      restoreCancelledOrderStock(state.orders[index]);
    }
    const orderId = getOrderIdentity(state.orders[index]);
    const shopStatus = getShopOrderStatus(status);
    const updatedShopOrders = state.shopOrders.map(order =>
      orderId && getOrderIdentity(order) === orderId
        ? { ...order, status: shopStatus.status, statusText: shopStatus.statusText }
        : order
    );

    if (typeof SportZoneAPI !== 'undefined' && orderId) {
      const backendOnline = await SportZoneAPI.isBackendOnline();
      if (backendOnline) {
        const backendStatus = status === 'Đã hủy'
          ? 'cancelled'
          : status === 'Đang xử lý'
            ? 'processing'
            : status === 'Đang giao hàng'
              ? 'shipping'
              : status === 'Đã hoàn thành'
                ? 'delivered'
                : 'pending';
        const result = await SportZoneAPI.updateOrderStatus(orderId, backendStatus);
        if (!result.success) {
          showToast(result.message || 'Không thể đồng bộ trạng thái đơn hàng với máy chủ.');
          renderOrders();
          return;
        }
      }
    }

    persistOrderUpdates(updated, updatedShopOrders, 'Đã cập nhật trạng thái đơn hàng.');
  }

  function renderCustomers() {
    const container = document.getElementById('customersTable');
    const query = normalize(document.getElementById('customerSearch').value);
    const customers = getCustomers().filter(customer =>
      normalize(`${customer.name} ${customer.email} ${customer.phone} ${customer.address}`).includes(query)
    );
    container.replaceChildren();
    document.getElementById('customersEmpty').hidden = customers.length > 0;
    customers.forEach(customer => {
      const contact = document.createElement('td');
      contact.append(
        createText('span', 'table-primary', customer.phone || 'Chưa có số điện thoại'),
        createText('span', 'table-secondary', customer.email || 'Chưa có email')
      );
      const row = document.createElement('tr');
      row.append(
        textCell(customer.name || 'Khách hàng'),
        contact,
        textCell(customer.address || '—'),
        textCell(customer.orders.length),
        textCell(formatCurrency(customer.spent))
      );
      container.appendChild(row);
    });
  }

  function getCustomers() {
    const customers = new Map();
    state.orders.forEach(order => {
      const info = order.customer || {};
      const email = normalize(info.email || '');
      const phone = normalize(info.phone || '');
      const name = normalize(info.fullName || '');
      const id = email || phone || name;
      if (!id) return;
      let customer = customers.get(id);
      if (!customer) {
        customer = {
          name: info.fullName || '',
          email: info.email || '',
          phone: info.phone || '',
          address: info.address || '',
          orders: [],
          spent: 0,
          latest: 0,
        };
        customers.set(id, customer);
      }
      customer.orders.push(order);
      customer.spent += getOrderStatus(order) === 'Đã hủy' ? 0 : getOrderTotal(order);
      if (getTimestamp(order) >= customer.latest) {
        customer.latest = getTimestamp(order);
        customer.address = info.address || customer.address;
      }
    });
    return [...customers.values()].sort((a, b) => b.latest - a.latest);
  }

  function renderRevenue() {
    const period = document.getElementById('revenuePeriod').value;
    const buckets = getRevenueBuckets(period);
    if (!buckets) return;
    revenueState.period = period;
    revenueState.buckets = buckets;

    const total = buckets.reduce((sum, bucket) => sum + bucket.total, 0);
    const orderCount = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
    setText('revenueTotal', formatCurrency(total));
    setText('deliveredCount', `${orderCount} đơn hoàn tất trong kỳ`);

    const labels = {
      day: { chart: 'Doanh thu theo ngày', table: 'Chi tiết doanh thu theo ngày', column: 'Ngày' },
      month: { chart: 'Doanh thu theo tháng', table: 'Chi tiết doanh thu theo tháng', column: 'Tháng' },
      year: { chart: 'Doanh thu theo năm', table: 'Chi tiết doanh thu theo năm', column: 'Năm' },
    }[period];
    setText('revenueChartTitle', labels.chart);
    setText('revenueTableTitle', labels.table);
    setText('revenuePeriodHeader', labels.column);
    setText('revenueChartSubtitle', getRevenuePeriodDescription(period));
    renderRevenueChart();

    const container = document.getElementById('revenueTable');
    container.replaceChildren();
    const visibleBuckets = buckets.filter(bucket => bucket.total > 0 || bucket.count > 0);
    document.getElementById('revenueEmpty').hidden = visibleBuckets.length > 0;
    visibleBuckets.slice().reverse().forEach(bucket => {
      const row = document.createElement('tr');
      row.append(textCell(bucket.label), textCell(bucket.count), textCell(formatCurrency(bucket.total)));
      container.appendChild(row);
    });
  }

  function updateRevenueSearchFields() {
    const period = document.getElementById('revenuePeriod').value;
    document.getElementById('revenueMonthField').hidden = period !== 'day';
    document.getElementById('revenueYearField').hidden = period !== 'month';
    document.getElementById('revenueYearRange').hidden = period !== 'year';
    setText('revenueSearchHint', {
      day: 'Chọn tháng để xem doanh thu từng ngày trong tháng đó.',
      month: 'Chọn năm để xem doanh thu theo từng tháng.',
      year: 'Chọn khoảng năm để xem doanh thu theo từng năm.',
    }[period]);
  }

  function renderRevenueChart() {
    renderChart(document.getElementById('revenueChart'), revenueState.buckets);
  }

  function renderChart(container, buckets) {
    container.replaceChildren();
    const max = Math.max(...buckets.map(bucket => bucket.total), 1);
    buckets.forEach((bucket, index) => {
      const column = createElement('div', 'chart-column');
      const amount = createText('span', 'chart-value', compactCurrency(bucket.total));
      const barWrap = createElement('div', 'chart-bar-wrap');
      const bar = createElement('div', `chart-bar${index === buckets.length - 1 ? ' is-current' : ''}`);
      bar.style.height = `${bucket.total === 0 ? 2 : Math.max(5, (bucket.total / max) * 100)}%`;
      bar.setAttribute('title', `${bucket.label}: ${formatCurrency(bucket.total)} (${bucket.count} đơn)`);
      bar.setAttribute('aria-label', `${bucket.label}: ${formatCurrency(bucket.total)}`);
      barWrap.appendChild(bar);
      column.append(amount, barWrap, createText('span', 'chart-label', bucket.label));
      container.appendChild(column);
    });
  }

  function renderDashboardMonthlyChart() {
    const now = new Date();
    const buckets = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      buckets.push({
        key: `${date.getFullYear()}-${date.getMonth()}`,
        label: new Intl.DateTimeFormat('vi-VN', { month: 'short' }).format(date),
        total: 0,
        count: 0,
      });
    }
    getRevenueOrders().forEach(order => {
      const date = parseDate(order.createdAt || order.timestamp);
      if (!date) return;
      const bucket = buckets.find(item => item.key === `${date.getFullYear()}-${date.getMonth()}`);
      if (bucket) {
        bucket.total += getRevenueOrderTotal(order);
        bucket.count += 1;
      }
    });
    renderChart(document.getElementById('dashboardChart'), buckets);
  }

  function initializeRevenueSearch() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    document.getElementById('revenueMonth').value = currentMonth;
    document.getElementById('revenueYear').value = String(currentYear);
    document.getElementById('revenueYearFrom').value = String(currentYear - 4);
    document.getElementById('revenueYearTo').value = String(currentYear);
    updateRevenueSearchFields();
  }

  function getRevenueBuckets(period) {
    const delivered = getRevenueOrders();
    const buckets = [];

    if (period === 'day') {
      const value = document.getElementById('revenueMonth').value;
      const match = /^(\d{4})-(\d{2})$/.exec(value);
      if (!match) {
        showToast('Vui lòng chọn tháng cần tra cứu.');
        return null;
      }
      const year = Number(match[1]);
      const month = Number(match[2]) - 1;
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      for (let day = 1; day <= daysInMonth; day += 1) {
        buckets.push({ key: `${year}-${month}-${day}`, label: String(day), total: 0, count: 0 });
      }
    } else if (period === 'month') {
      const year = Number(document.getElementById('revenueYear').value);
      if (!isValidRevenueYear(year)) {
        showToast('Vui lòng nhập năm hợp lệ từ 2000 đến 2100.');
        return null;
      }
      for (let month = 0; month < 12; month += 1) {
        buckets.push({
          key: `${year}-${month}`,
          label: new Intl.DateTimeFormat('vi-VN', { month: 'short' }).format(new Date(year, month, 1)),
          total: 0,
          count: 0,
        });
      }
    } else if (period === 'year') {
      const startYear = Number(document.getElementById('revenueYearFrom').value);
      const endYear = Number(document.getElementById('revenueYearTo').value);
      if (!isValidRevenueYear(startYear) || !isValidRevenueYear(endYear) || startYear > endYear) {
        showToast('Vui lòng chọn khoảng năm hợp lệ (từ năm 2000 đến 2100).');
        return null;
      }
      if (endYear - startYear > 20) {
        showToast('Khoảng tra cứu không được vượt quá 20 năm.');
        return null;
      }
      for (let year = startYear; year <= endYear; year += 1) {
        buckets.push({ key: String(year), label: String(year), total: 0, count: 0 });
      }
    } else {
      showToast('Vui lòng chọn cách thống kê doanh thu.');
      return null;
    }

    delivered.forEach(order => {
      const date = parseDate(order.createdAt || order.timestamp);
      if (!date) return;
      const key = period === 'day'
        ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
        : period === 'month'
          ? `${date.getFullYear()}-${date.getMonth()}`
          : String(date.getFullYear());
      const bucket = buckets.find(item => item.key === key);
      if (bucket) {
        bucket.total += getRevenueOrderTotal(order);
        bucket.count += 1;
      }
    });
    return buckets;
  }

  function getRevenueOrders() {
    const adminOrders = new Map(
      state.orders
        .map(order => [getOrderIdentity(order), order])
        .filter(([id]) => id)
    );
    const revenueOrders = state.shopOrders.filter(order => {
      const matchingAdminOrder = adminOrders.get(getOrderIdentity(order));
      return !matchingAdminOrder && isCompletedOrder(order) &&
        parseDate(order.createdAt || order.timestamp);
    });
    state.orders.forEach(order => {
      if (getOrderStatus(order) === 'Đã hoàn thành' &&
        parseDate(order.createdAt || order.timestamp)) {
        revenueOrders.push(order);
      }
    });
    return revenueOrders;
  }

  function isCompletedOrder(order) {
    return getOrderStatus(order) === 'Đã hoàn thành' ||
      order.statusText === 'Giao hàng thành công';
  }

  function getRevenueOrderTotal(order) {
    const value = Number(order.totalAmount ?? order.total);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  function getRevenuePeriodDescription(period) {
    if (period === 'day') {
      const value = document.getElementById('revenueMonth').value;
      const date = value ? new Date(`${value}-01T00:00:00`) : new Date();
      return new Intl.DateTimeFormat('vi-VN', { month: 'long', year: 'numeric' }).format(date);
    }
    if (period === 'month') return `Năm ${document.getElementById('revenueYear').value}`;
    return `Từ năm ${document.getElementById('revenueYearFrom').value} đến năm ${document.getElementById('revenueYearTo').value}`;
  }

  function isValidRevenueYear(year) {
    return Number.isInteger(year) && year >= 2000 && year <= 2100;
  }

  function persistArray(key, value, successMessage) {
    try {
      const serialized = JSON.stringify(value);
      localStorage.setItem(key, serialized);
      if (localStorage.getItem(key) !== serialized) {
        throw new Error('Dữ liệu lưu không khớp với nội dung vừa ghi.');
      }
      if (key === PRODUCTS_KEY) state.products = value;
      if (key === ORDERS_KEY) state.orders = value;
      document.getElementById('storageNotice').hidden = true;
      renderAll();
      showToast(successMessage);
      return true;
    } catch (error) {
      console.error('[Admin] Không thể lưu dữ liệu:', error);
      showToast('Không thể lưu thay đổi. Vui lòng kiểm tra bộ nhớ trình duyệt.');
      return false;
    }
  }

  function persistOrderUpdates(orders, shopOrders, successMessage) {
    let previousOrders;
    let previousShopOrders;
    try {
      previousOrders = localStorage.getItem(ORDERS_KEY);
      previousShopOrders = localStorage.getItem(SHOP_ORDERS_KEY);
      const serializedOrders = JSON.stringify(orders);
      const serializedShopOrders = JSON.stringify(shopOrders);
      localStorage.setItem(ORDERS_KEY, serializedOrders);
      localStorage.setItem(SHOP_ORDERS_KEY, serializedShopOrders);
      if (localStorage.getItem(ORDERS_KEY) !== serializedOrders ||
        localStorage.getItem(SHOP_ORDERS_KEY) !== serializedShopOrders) {
        throw new Error('Dữ liệu trạng thái đơn hàng lưu không khớp.');
      }
      state.orders = orders;
      state.shopOrders = shopOrders;
      document.getElementById('storageNotice').hidden = true;
      renderAll();
      showToast(successMessage);
      return true;
    } catch (error) {
      try {
        if (previousOrders !== undefined) {
          if (previousOrders === null) localStorage.removeItem(ORDERS_KEY);
          else localStorage.setItem(ORDERS_KEY, previousOrders);
        }
        if (previousShopOrders !== undefined) {
          if (previousShopOrders === null) localStorage.removeItem(SHOP_ORDERS_KEY);
          else localStorage.setItem(SHOP_ORDERS_KEY, previousShopOrders);
        }
      } catch (rollbackError) {
        console.error('[Admin] Không thể khôi phục trạng thái đơn hàng:', rollbackError);
      }
      console.error('[Admin] Không thể lưu trạng thái đơn hàng:', error);
      showToast('Không thể lưu thay đổi trạng thái đơn hàng.');
      return false;
    }
  }

  function handleStorageChange(event) {
    if (event.key === 'sz_currentUser' || event.key === 'sz_user') {
      if (typeof Auth === 'undefined' || !Auth.isAdmin()) {
        window.location.replace('../account.html');
      }
      return;
    }
    if (event.key !== PRODUCTS_KEY && event.key !== ORDERS_KEY &&
      event.key !== SHOP_ORDERS_KEY && event.key !== null) return;
    loadData();
    renderAll();
  }

  function logoutAdmin() {
    Auth.setCurrentUser(null);
    window.location.replace('../account.html');
  }

  function actionButton(action, id, label, className) {
    const button = createText('button', className, label);
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.id = String(id);
    return button;
  }

  function textCell(value, primary) {
    const cell = document.createElement('td');
    cell.appendChild(createText('span', primary ? 'table-primary' : '', value));
    return cell;
  }

  function statusCell(status) {
    const cell = document.createElement('td');
    const normalizedStatus = normalizeOrderStatus(status);
    cell.appendChild(createText(
      'span',
      `status-pill status-pill--${getOrderStatusClass(normalizedStatus)}`,
      normalizedStatus
    ));
    return cell;
  }

  function getOrderStatusClass(status) {
    return {
      'Chờ xác nhận': 'waiting',
      'Đang xử lý': 'processing',
      'Đang giao hàng': 'shipping',
      'Đã hoàn thành': 'completed',
      'Đã hủy': 'cancelled',
    }[normalizeOrderStatus(status)] || 'waiting';
  }

  function normalizeOrderStatus(status) {
    const value = typeof status === 'string' ? status.trim() : '';
    const aliases = {
      pending: 'Chờ xác nhận',
      'Đã xác nhận': 'Đang xử lý',
      'Đang chuẩn bị hàng': 'Đang xử lý',
      preparing: 'Đang xử lý',
      shipping: 'Đang giao hàng',
      'Đang vận chuyển': 'Đang giao hàng',
      delivered: 'Đã hoàn thành',
      completed: 'Đã hoàn thành',
      'Đã giao hàng': 'Đã hoàn thành',
      'Giao hàng thành công': 'Đã hoàn thành',
      cancelled: 'Đã hủy',
      canceled: 'Đã hủy',
    };
    return aliases[value] || value || 'Chờ xác nhận';
  }

  function getShopOrderStatus(status) {
    const shopStatuses = {
      'Chờ xác nhận': { status: 'Chờ xác nhận', statusText: 'Chờ xác nhận' },
      'Đang xử lý': { status: 'Đang chuẩn bị hàng', statusText: 'Đang chuẩn bị hàng' },
      'Đang giao hàng': { status: 'Đang giao hàng', statusText: 'Đang vận chuyển' },
      'Đã hoàn thành': { status: 'Đã giao hàng', statusText: 'Giao hàng thành công' },
      'Đã hủy': { status: 'Đã hủy', statusText: 'Đã hủy đơn' },
    };
    return shopStatuses[status];
  }

  function createElement(tag, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    return element;
  }

  function createText(tag, className, value) {
    const element = createElement(tag, className);
    element.textContent = String(value ?? '');
    return element;
  }

  function setText(id, value) {
    document.getElementById(id).textContent = String(value);
  }

  function getOrderStatus(order) {
    return normalizeOrderStatus(order.status);
  }

  function getOrderIdentity(order) {
    const id = order.orderId ?? order.id;
    return id === null || id === undefined ? '' : String(id).trim();
  }

  function getOrderTotal(order) {
    const value = Number(order.total);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  function getProductPrice(product) {
    const value = Number(product.price);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  function getStock(product) {
    const value = Number(product.stock ?? product.quantity ?? 0);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  }

  function getTimestamp(order) {
    return parseDate(order.createdAt || order.timestamp)?.getTime() || 0;
  }

  function parseDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value) {
    const date = parseDate(value);
    return date
      ? new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
      : '—';
  }

  function formatCurrency(value) {
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency',
      currency: 'VND',
      maximumFractionDigits: 0,
    }).format(Number.isFinite(value) ? value : 0);
  }

  function compactCurrency(value) {
    if (value >= 1000000) return `${(value / 1000000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr`;
    if (value >= 1000) return `${Math.round(value / 1000)}k`;
    return formatCurrency(value);
  }

  function normalize(value) {
    return String(value || '').trim().toLocaleLowerCase('vi-VN');
  }

  function createId() {
    return `SZP-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
  }

  function showToast(message) {
    const toast = document.getElementById('adminToast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3000);
  }
})();
