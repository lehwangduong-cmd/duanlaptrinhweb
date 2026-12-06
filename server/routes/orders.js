/**
 * ============================================================
 * SportZone - Order Routes (/api/orders)
 * ============================================================
 */

const express = require('express');
const router = express.Router();
const db = require('../database');
const { authenticateToken, requireAdmin, optionalToken } = require('../middleware/auth');

function formatOrder(o) {
  if (!o) return null;
  return {
    ...o,
    items: o.items ? JSON.parse(o.items) : []
  };
}

/**
 * POST /api/orders
 * Tạo đơn hàng mới từ giỏ hàng
 */
router.post('/', optionalToken, (req, res) => {
  const {
    id: bodyId,
    orderId: bodyOrderId,
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress,
    paymentMethod,
    paymentStatus: bodyPaymentStatus,
    items,
    shippingFee,
    discount,
    notes
  } = req.body;

  if (!customerName || !customerPhone || !shippingAddress || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'Vui lòng cung cấp đầy đủ thông tin nhận hàng và sản phẩm trong giỏ!'
    });
  }

  // Tính tổng tiền từ backend để chống gian lận giá client
  let subtotal = 0;
  for (const item of items) {
    const qty = Math.max(1, parseInt(item.quantity) || 1);
    const price = Number(item.price) || 0;
    subtotal += price * qty;
  }

  const fee = Math.max(0, Number(shippingFee) || 0);
  const discountAmount = Math.max(0, Number(discount) || 0);
  const totalAmount = Math.max(0, subtotal + fee - discountAmount);
  const requestedOrderId = typeof (bodyOrderId || bodyId) === 'string' ? (bodyOrderId || bodyId).trim() : '';
  const existingOrder = requestedOrderId ? db.prepare('SELECT id FROM orders WHERE id = ?').get(requestedOrderId) : null;
  const orderId = (requestedOrderId && !existingOrder)
    ? requestedOrderId
    : 'SZ-ORD-' + Math.floor(100000 + Math.random() * 900000);
  const userId = req.user ? req.user.id : (req.body.userId || 'GUEST');
  const createdAt = new Date().toISOString();
  const isTransfer = paymentMethod === 'bank_transfer' || paymentMethod === 'transfer';
  const resolvedPaymentStatus = isTransfer ? 'pending_verification' : 'unpaid';

  // Thực hiện Transaction: Lưu đơn hàng và trừ tồn kho
  const createOrderTransaction = db.transaction(() => {
    // 1. Trừ số lượng tồn kho sản phẩm
    const updateStock = db.prepare('UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ?');
    for (const item of items) {
      if (item.id) {
        updateStock.run(Number(item.quantity) || 1, item.id);
      }
    }

    // 2. Chèn đơn hàng mới
    const insertOrder = db.prepare(`
      INSERT INTO orders (
        id, userId, customerName, customerEmail, customerPhone,
        shippingAddress, paymentMethod, paymentStatus, orderStatus,
        items, subtotal, shippingFee, totalAmount, notes, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertOrder.run(
      orderId,
      userId,
      customerName.trim(),
      customerEmail ? customerEmail.trim() : '',
      customerPhone.trim(),
      shippingAddress.trim(),
      paymentMethod || 'cod',
      bodyPaymentStatus === 'pending' ? 'pending_verification' : resolvedPaymentStatus,
      'pending',
      JSON.stringify(items),
      subtotal,
      fee,
      totalAmount,
      notes || '',
      createdAt
    );

    return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  });

  try {
    const newOrder = createOrderTransaction();
    res.status(201).json({
      success: true,
      message: 'Đặt hàng thành công! Mã đơn của bạn là ' + orderId,
      data: formatOrder(newOrder)
    });
  } catch (err) {
    console.error('Lỗi tạo đơn hàng:', err);
    res.status(500).json({
      success: false,
      message: 'Không thể tạo đơn hàng.',
      error: err.message
    });
  }
});

/**
 * GET /api/orders/my-orders
 * Lấy lịch sử đơn hàng của người dùng đang đăng nhập
 */
router.get('/my-orders', authenticateToken, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT * FROM orders 
      WHERE userId = ? OR customerEmail = ? 
      ORDER BY createdAt DESC
    `).all(req.user.id, req.user.email);

    res.json({
      success: true,
      count: rows.length,
      data: rows.map(formatOrder)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/orders
 * Lấy tất cả đơn hàng (Chỉ dành cho Quản trị viên)
 */
router.get('/', authenticateToken, requireAdmin, (req, res) => {
  try {
    const { status, q } = req.query;
    let conditions = [];
    let params = [];

    if (status && status !== 'all') {
      conditions.push('orderStatus = ?');
      params.push(status);
    }

    if (q) {
      conditions.push('(id LIKE ? OR customerName LIKE ? OR customerPhone LIKE ? OR customerEmail LIKE ?)');
      const pattern = `%${q}%`;
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT * FROM orders ${whereClause} ORDER BY createdAt DESC`;
    const rows = db.prepare(sql).all(...params);

    res.json({
      success: true,
      count: rows.length,
      data: rows.map(formatOrder)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/orders/:id
 * Xem chi tiết một đơn hàng theo mã đơn
 */
router.get('/:id', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng này.' });
    }
    res.json({ success: true, data: formatOrder(order) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/orders/:id/status
 * Cập nhật trạng thái đơn hàng (Chỉ dành cho Quản trị viên)
 */
router.put('/:id/status', authenticateToken, (req, res) => {
  const { orderStatus, paymentStatus } = req.body;
  const id = req.params.id;

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng cần cập nhật!' });
  }

  const cancelledAliases = ['cancelled', 'canceled', 'đã hủy', 'da huy'];
  const normalizeStatus = (value) => String(value || '')
    .trim()
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const normalizedRequestedStatus = normalizeStatus(orderStatus);
  const normalizedOrderStatus = normalizeStatus(order?.orderStatus);
  const isCancelling = cancelledAliases.includes(normalizedRequestedStatus);
  const isAlreadyCancelled = cancelledAliases.includes(normalizedOrderStatus);

  if (req.user.role !== 'admin') {
    const ownsOrder = order.userId === req.user.id ||
      (order.customerEmail && req.user.email &&
        order.customerEmail.toLowerCase() === req.user.email.toLowerCase());

    if (!ownsOrder || !isCancelling) {
      return res.status(403).json({
        success: false,
        message: 'Bạn chỉ được phép hủy đơn hàng của chính mình!'
      });
    }

    if (String(order.orderStatus || '').trim() !== 'pending') {
      return res.status(400).json({
        success: false,
        message: 'Chỉ có thể hủy đơn khi đơn đang chờ xác nhận!'
      });
    }
  }

  try {
    const updateTransaction = db.transaction(() => {
      if (isCancelling && !isAlreadyCancelled) {
        let items = [];
        try {
          items = Array.isArray(order.items) ? order.items : JSON.parse(order.items || '[]');
        } catch (parseError) {
          throw new Error('Dữ liệu sản phẩm trong đơn hàng không hợp lệ.');
        }

        const quantitiesByProduct = new Map();
        for (const item of items) {
          const productId = item?.id ?? item?.productId;
          const quantity = Math.max(1, parseInt(item?.quantity) || 1);
          if (productId !== undefined && productId !== null && productId !== '') {
            const key = String(productId);
            quantitiesByProduct.set(key, (quantitiesByProduct.get(key) || 0) + quantity);
          }
        }

        const restock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
        for (const [productId, quantity] of quantitiesByProduct) {
          restock.run(quantity, Number(productId));
        }
      }

      db.prepare(`
        UPDATE orders
        SET orderStatus = COALESCE(?, orderStatus),
            paymentStatus = COALESCE(?, paymentStatus)
        WHERE id = ?
      `).run(isCancelling ? 'cancelled' : orderStatus, paymentStatus, id);
    });

    updateTransaction();

    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);

    res.json({
      success: true,
      message: 'Cập nhật trạng thái đơn hàng thành công!',
      data: formatOrder(updated)
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Không thể cập nhật đơn hàng.', error: err.message });
  }
});

const paidOrdersCache = new Map();
const webhookLogs = [];

function normalizeOrderCode(str) {
  return String(str || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function handleWebhookPayment(req, res) {
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const rawQuery = JSON.stringify(req.query || {});
  const combinedText = `${rawBody} ${rawQuery}`;

  const logEntry = {
    time: new Date().toISOString(),
    method: req.method,
    ip: req.ip || req.headers['x-forwarded-for'] || '',
    body: rawBody.slice(0, 500),
    query: req.query
  };
  webhookLogs.unshift(logEntry);
  if (webhookLogs.length > 30) webhookLogs.pop();

  // Tìm mã đơn hàng SZ... (chấp nhận cả có dấu gạch ngang như SZ-20261118-V944 hoặc viết liền như SZ20261118V944 do ngân hàng bỏ dấu)
  let targetOrderId = null;
  const match = combinedText.match(/SZ[-_]?[A-Za-z0-9\-_]+/i);
  if (match) {
    targetOrderId = match[0].toUpperCase();
  }

  if (!targetOrderId) {
    return res.status(400).json({
      success: false,
      message: 'Không tìm thấy mã đơn hàng (SZ...) trong nội dung thông báo.',
      received: rawBody.slice(0, 200)
    });
  }

  const normTarget = normalizeOrderCode(targetOrderId);

  // Tìm đơn hàng chuẩn trong SQLite nếu có
  let canonicalId = targetOrderId;
  try {
    const all = db.prepare('SELECT id FROM orders ORDER BY createdAt DESC LIMIT 100').all();
    const found = all.find(o => normalizeOrderCode(o.id) === normTarget);
    if (found) {
      canonicalId = found.id;
    }
  } catch (e) {}

  // 1. Lưu vào cache bộ nhớ tức thì để web truy vấn có ngay (lưu cả mã gốc, mã nhận được và mã chuẩn hóa)
  const paidInfo = { paid: true, time: Date.now(), canonicalId, targetOrderId };
  paidOrdersCache.set(canonicalId, paidInfo);
  paidOrdersCache.set(targetOrderId, paidInfo);
  paidOrdersCache.set(normTarget, paidInfo);

  // 2. Cập nhật vào SQLite nếu đơn hàng có trong cơ sở dữ liệu server
  try {
    db.prepare(`
      UPDATE orders
      SET paymentStatus = 'paid',
          orderStatus = CASE WHEN orderStatus = 'pending' THEN 'processing' ELSE orderStatus END
      WHERE id = ? OR id = ?
    `).run(canonicalId, targetOrderId);
  } catch (err) {
    console.warn('[Webhook] Lỗi update SQLite:', err.message);
  }

  // 3. Đồng bộ tức thì lên Cloud Firestore
  const syncToFirestore = (docId) => {
    if (!docId) return;
    fetch(`https://firestore.googleapis.com/v1/projects/sportzone-sync-v2/databases/(default)/documents/sz_orders/${encodeURIComponent(docId)}?updateMask.fieldPaths=paymentStatus&updateMask.fieldPaths=paymentStatusCode&updateMask.fieldPaths=paymentUpdatedAt`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          paymentStatus: { stringValue: 'Đã thanh toán' },
          paymentStatusCode: { stringValue: 'paid' },
          paymentUpdatedAt: { stringValue: new Date().toISOString() }
        }
      })
    }).catch(err => console.warn('[Webhook] Lỗi đẩy Firestore:', err.message));
  };

  syncToFirestore(canonicalId);
  if (canonicalId !== targetOrderId) {
    syncToFirestore(targetOrderId);
  }

  return res.json({
    success: true,
    message: `Đã xác nhận thanh toán thành công cho đơn hàng ${canonicalId}!`,
    orderId: canonicalId,
    receivedCode: targetOrderId
  });
}

router.post('/webhook/payment', handleWebhookPayment);
router.get('/webhook/payment', handleWebhookPayment);

/**
 * GET /api/orders/webhook/payment-status
 * Web client kiểm tra trạng thái thanh toán trực tiếp qua backend Railway
 */
router.get('/webhook/payment-status', (req, res) => {
  const rawId = String(req.query.orderId || '').trim();
  if (!rawId) {
    return res.status(400).json({ success: false, paid: false, message: 'Thiếu orderId' });
  }

  const orderId = rawId.toUpperCase();
  const normId = normalizeOrderCode(orderId);

  // 1. Kiểm tra trực tiếp trong bộ nhớ cache
  if (paidOrdersCache.has(orderId) || paidOrdersCache.has(normId)) {
    return res.json({ success: true, paid: true, status: 'paid', orderId });
  }

  // Duyệt qua cache đối chiếu mã chuẩn hóa (phòng trường hợp 1 bên có dấu gạch ngang, 1 bên không)
  for (const [key, val] of paidOrdersCache.entries()) {
    if (normalizeOrderCode(key) === normId && val && val.paid) {
      return res.json({ success: true, paid: true, status: 'paid', orderId });
    }
  }

  // 2. Kiểm tra trong SQLite database
  try {
    const order = db.prepare('SELECT paymentStatus FROM orders WHERE id = ?').get(orderId);
    if (order && (order.paymentStatus === 'paid' || order.paymentStatus === 'Đã thanh toán')) {
      return res.json({ success: true, paid: true, status: 'paid', orderId });
    }
    const all = db.prepare('SELECT id, paymentStatus FROM orders ORDER BY createdAt DESC LIMIT 100').all();
    const found = all.find(o => normalizeOrderCode(o.id) === normId);
    if (found && (found.paymentStatus === 'paid' || found.paymentStatus === 'Đã thanh toán')) {
      return res.json({ success: true, paid: true, status: 'paid', orderId });
    }
  } catch (e) {}

  return res.json({ success: true, paid: false, status: 'unpaid', orderId });
});

/**
 * GET /api/orders/webhook/debug
 * Xem lịch sử các request webhook gần nhất để gỡ lỗi
 */
router.get('/webhook/debug', (req, res) => {
  res.json({
    success: true,
    totalLogs: webhookLogs.length,
    recentLogs: webhookLogs,
    paidOrders: Array.from(paidOrdersCache.keys())
  });
});

/**
 * PUT /api/orders/:id/payment
 * Cập nhật phương thức hoặc ghi nhận chờ xác nhận thanh toán (không tự đánh dấu paid)
 */
router.put('/:id/payment', optionalToken, (req, res) => {
  const id = req.params.id;
  const { paymentMethod } = req.body;
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng!' });
  }
  if (order.paymentStatus === 'paid') {
    return res.json({ success: true, message: 'Đơn hàng đã được thanh toán trước đó.', data: formatOrder(order) });
  }

  const nextMethod = paymentMethod === 'transfer' || paymentMethod === 'bank_transfer' ? 'transfer' : 'cod';
  const nextPaymentStatus = nextMethod === 'transfer' ? 'pending_verification' : 'unpaid';

  try {
    db.prepare('UPDATE orders SET paymentMethod = ?, paymentStatus = ? WHERE id = ?')
      .run(nextMethod, nextPaymentStatus, id);
    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    res.json({ success: true, message: 'Đã ghi nhận phương thức thanh toán.', data: formatOrder(updated) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Không thể cập nhật thanh toán.', error: err.message });
  }
});

module.exports = router;
