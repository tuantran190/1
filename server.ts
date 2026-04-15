import express from 'express';
import cors from 'cors';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { db } from './src/server/db.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(cors());
  app.use(express.json());

  // API Routes
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Auth
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body;
    const user = db.prepare('SELECT * FROM TaiKhoan WHERE username = ? AND password = ?').get(username, password);
    if (user) {
      res.json({ success: true, user });
    } else {
      res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
  });

  // Flowers
  app.get('/api/flowers', (req, res) => {
    const flowers = db.prepare('SELECT * FROM MauHoa').all();
    res.json(flowers);
  });

  app.get('/api/flowers/:id', (req, res) => {
    const flower = db.prepare('SELECT * FROM MauHoa WHERE id = ?').get(req.params.id) as any;
    if (flower) {
      const recipe = db.prepare(`
        SELECT c.quantity, n.name, n.unit 
        FROM CongThucCamHoa c
        JOIN NguyenLieu_PhuKien n ON c.material_id = n.id
        WHERE c.model_id = ?
      `).all(flower.id);
      res.json({ ...flower, recipe });
    } else {
      res.status(404).json({ message: 'Flower not found' });
    }
  });

  // Orders
  app.post('/api/orders', (req, res) => {
    const { customer_id, model_id, quantity, card_message, special_instructions, delivery_address, delivery_date, total_price } = req.body;
    
    try {
      db.prepare('BEGIN').run();
      
      const result = db.prepare(`
        INSERT INTO DonHang (customer_id, status, total_price, delivery_date, delivery_address, card_message, special_instructions)
        VALUES (?, 'Chờ duyệt', ?, ?, ?, ?, ?)
      `).run(customer_id, total_price, delivery_date, delivery_address, card_message, special_instructions);
      
      const orderId = result.lastInsertRowid;
      
      db.prepare(`
        INSERT INTO ChiTietDonHang (order_id, model_id, quantity, price)
        VALUES (?, ?, ?, ?)
      `).run(orderId, model_id, quantity, total_price / quantity);
      
      db.prepare('COMMIT').run();
      res.json({ success: true, orderId });
    } catch (error) {
      db.prepare('ROLLBACK').run();
      res.status(500).json({ success: false, error: 'Failed to create order' });
    }
  });

  app.get('/api/orders', (req, res) => {
    const orders = db.prepare(`
      SELECT d.*, t.full_name as customer_name, t.phone as customer_phone
      FROM DonHang d
      JOIN TaiKhoan t ON d.customer_id = t.id
      ORDER BY d.created_at DESC
    `).all();
    res.json(orders);
  });

  // Artisan updates order to "Đang giao" -> deduct inventory
  app.put('/api/orders/:id/status', (req, res) => {
    const { status, pod_image_url } = req.body;
    const orderId = req.params.id;
    
    try {
      db.prepare('BEGIN').run();
      
      db.prepare('UPDATE DonHang SET status = ? WHERE id = ?').run(status, orderId);
      
      if (status === 'Đang giao') {
        // Deduct inventory
        const details = db.prepare('SELECT model_id, quantity FROM ChiTietDonHang WHERE order_id = ?').all(orderId) as any[];
        for (const detail of details) {
          const recipe = db.prepare('SELECT material_id, quantity FROM CongThucCamHoa WHERE model_id = ?').all(detail.model_id) as any[];
          for (const item of recipe) {
            const totalNeeded = item.quantity * detail.quantity;
            db.prepare('UPDATE NguyenLieu_PhuKien SET quantity = quantity - ? WHERE id = ?').run(totalNeeded, item.material_id);
          }
        }
      }

      if (status === 'Hoàn thành' && pod_image_url) {
         db.prepare('INSERT INTO PhieuGiaoHang (order_id, status, pod_image_url) VALUES (?, ?, ?)').run(orderId, status, pod_image_url);
      }
      
      db.prepare('COMMIT').run();
      res.json({ success: true });
    } catch (error) {
      db.prepare('ROLLBACK').run();
      res.status(500).json({ success: false, error: 'Failed to update order status' });
    }
  });

  // Admin Dashboard
  app.get('/api/admin/dashboard', (req, res) => {
    const revenue = db.prepare("SELECT SUM(total_price) as total FROM DonHang WHERE status = 'Hoàn thành'").get() as any;
    const lowStock = db.prepare("SELECT * FROM NguyenLieu_PhuKien WHERE quantity < 50").all();
    const ordersByStatus = db.prepare("SELECT status, COUNT(*) as count FROM DonHang GROUP BY status").all();
    
    res.json({
      revenue: revenue?.total || 0,
      lowStock,
      ordersByStatus
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
