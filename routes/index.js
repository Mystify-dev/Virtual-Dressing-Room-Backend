require('dotenv').config();
const express = require('express');
const router = express.Router();
const db = require('../db');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const Replicate = require('replicate');

const replicate = new Replicate({
  auth: process.env.REPLICATE_API_TOKEN,
});

const uploadDir = 'public/uploads';
if (!fs.existsSync(uploadDir)){
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) { cb(null, uploadDir) },
  filename: function (req, file, cb) { cb(null, Date.now() + path.extname(file.originalname)) }
});
const upload = multer({ storage: storage });

/* GET: Obtener todo el armario */
router.get('/', (req, res) => {
  // SE AGREGÓ p.es_wishlist a la consulta
  const query = `
    SELECT p.id, p.nombre_descriptivo, p.imagen_url, p.color_principal, p.es_wishlist, c.nombre AS categoria, p.categoria_id
    FROM prendas p
           JOIN categorias c ON p.categoria_id = c.id
  `;
  db.query(query, (err, results) => {
    if (err) return res.status(500).json({ error: 'Hubo un error al buscar el armario' });
    res.json(results);
  });
});

/* POST: Guardar prenda */
router.post('/prendas', upload.single('imagen'), (req, res) => {
  const { categoria_id, nombre_descriptivo, color_principal } = req.body;
  // Si no se especifica, por defecto entra a evaluación (es_wishlist = 1)
  const es_wishlist = req.body.es_wishlist !== undefined ? req.body.es_wishlist : 1;
  const imagen_url = req.file ? `http://localhost:3000/uploads/${req.file.filename}` : '';

  const query = 'INSERT INTO prendas (categoria_id, nombre_descriptivo, imagen_url, color_principal, es_wishlist) VALUES (?, ?, ?, ?, ?)';
  db.query(query, [categoria_id, nombre_descriptivo, imagen_url, color_principal, es_wishlist], (err, result) => {
    if (err) return res.status(500).json({ error: 'Error al guardar la prenda' });
    res.json({ message: 'Prenda guardada con éxito', id: result.insertId });
  });
});

/* =======================================================
   NUEVA RUTA: Comprar / Mover a Armario Permanente
   ======================================================= */
router.put('/prendas/:id/comprar', (req, res) => {
  const idPrenda = req.params.id;
  // Actualizamos es_wishlist a 0 (Falso) para que pase al armario físico
  const query = 'UPDATE prendas SET es_wishlist = 0 WHERE id = ?';
  db.query(query, [idPrenda], (err, result) => {
    if (err) return res.status(500).json({ error: 'Error al actualizar el estado' });
    res.json({ message: 'Prenda movida al armario permanente' });
  });
});

/* DELETE: Borrar prenda (Sirve también para Descartar) */
router.delete('/prendas/:id', (req, res) => {
  const idPrenda = req.params.id;
  const query = 'DELETE FROM prendas WHERE id = ?';
  db.query(query, [idPrenda], (err, result) => {
    if (err) return res.status(500).json({ error: 'Error al borrar' });
    res.json({ message: 'Eliminada' });
  });
});

/* PUT: Editar prenda */
router.put('/prendas/:id', upload.single('imagen'), (req, res) => {
  const idPrenda = req.params.id;
  const { categoria_id, nombre_descriptivo, color_principal } = req.body;

  if (req.file) {
    const imagen_url = `http://localhost:3000/uploads/${req.file.filename}`;
    const query = 'UPDATE prendas SET categoria_id = ?, nombre_descriptivo = ?, color_principal = ?, imagen_url = ? WHERE id = ?';
    db.query(query, [categoria_id, nombre_descriptivo, color_principal, imagen_url, idPrenda], (err, result) => {
      if (err) return res.status(500).json({ error: 'Error al actualizar con imagen nueva' });
      res.json({ message: 'Prenda actualizada con imagen' });
    });
  } else {
    const query = 'UPDATE prendas SET categoria_id = ?, nombre_descriptivo = ?, color_principal = ? WHERE id = ?';
    db.query(query, [categoria_id, nombre_descriptivo, color_principal, idPrenda], (err, result) => {
      if (err) return res.status(500).json({ error: 'Error al actualizar textos' });
      res.json({ message: 'Prenda actualizada sin tocar la imagen' });
    });
  }
});

/* =======================================================
   NUEVA RUTA MÁGICA: PIPELINE SECUENCIAL DE OUTFITS
   ======================================================= */
router.post('/generar-outfit', async (req, res) => {
  try {
    const { top_url, top_des, bottom_url, bottom_des } = req.body;
    const rutaModelo = path.join(__dirname, '../modelo.jpg');

    const processGarmTo64 = (url) => {
      if (!url) return null;
      const nombreArchivo = url.split('/').pop();
      const ruta = path.join(__dirname, '../public/uploads', nombreArchivo);
      if (!fs.existsSync(ruta)) return null;

      const bitmap = fs.readFileSync(ruta);
      const ext = path.extname(ruta).replace('.', '');
      return `data:image/${ext};base64,${bitmap.toString('base64')}`;
    };

    const garm_img_top = processGarmTo64(top_url);
    const garm_img_bottom = processGarmTo64(bottom_url);

    if (!garm_img_top && !garm_img_bottom) {
      return res.status(400).json({ error: "Debes elegir al menos una prenda." });
    }

    const modelBitmap = fs.readFileSync(rutaModelo);
    const modelExt = path.extname(rutaModelo).replace('.', '');

    let current_human_img = `data:image/${modelExt};base64,${modelBitmap.toString('base64')}`;

    console.log("🧠 Iniciando Pipeline de Outfit...");

    // CASO 1: Es un Vestido
    if (top_url && top_url === bottom_url) {
      console.log("👗 Procesando Vestido...");
      const output = await replicate.run(
          "cuuupid/idm-vton:906425dbca90663ff5427624839572cc56ea7d380343d13e2a4c4b09d3f0c30f",
          { input: { crop: false, seed: 42, steps: 30, category: "dresses", garment_des: top_des, garm_img: garm_img_top, human_img: current_human_img } }
      );
      current_human_img = Array.isArray(output) ? String(output[0]) : String(output);
      return res.json({ imagen_generada: current_human_img });
    }

    // CASO 2: Procesar Prenda Superior
    if (garm_img_top && top_url !== bottom_url) {
      console.log("👕 Procesando Prenda Superior... (Aprox 15s)");
      const outputTop = await replicate.run(
          "cuuupid/idm-vton:906425dbca90663ff5427624839572cc56ea7d380343d13e2a4c4b09d3f0c30f",
          { input: { crop: false, seed: 42, steps: 30, category: "upper_body", garment_des: top_des, garm_img: garm_img_top, human_img: current_human_img } }
      );
      current_human_img = Array.isArray(outputTop) ? String(outputTop[0]) : String(outputTop);
    }

    // CASO 3: Procesar Prenda Inferior
    if (garm_img_bottom && top_url !== bottom_url) {
      console.log("👖 Procesando Prenda Inferior... (Aprox 15s)");
      const outputBottom = await replicate.run(
          "cuuupid/idm-vton:906425dbca90663ff5427624839572cc56ea7d380343d13e2a4c4b09d3f0c30f",
          { input: { crop: false, seed: 42, steps: 30, category: "lower_body", garment_des: bottom_des, garm_img: garm_img_bottom, human_img: current_human_img } }
      );
      current_human_img = Array.isArray(outputBottom) ? String(outputBottom[0]) : String(outputBottom);
    }

    console.log("✨ ¡Outfit Completo Generado con Éxito!");
    res.json({ imagen_generada: current_human_img });

  } catch (error) {
    console.error("❌ ERROR EXACTO EN OUTFIT:", error.message);
    res.status(500).json({ error: error.message || "Fallo en la IA" });
  }
});

module.exports = router;