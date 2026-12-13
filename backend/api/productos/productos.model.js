const pool = require('../../conexion');

/**
 * Obtener todos los productos (con filtros opcionales)
 */
const obtenerTodos = async (filtros = {}) => {
  let query = `
    SELECT 
      p.id,
      p.nombre,
      p.descripcion,
      p.ingredientes,
      p.precio,
      COALESCE(pv.stock, p.stock) as stock,
      p.stock as stock_propio,
      p.stock_vinculado_id,
      pv.nombre as stock_vinculado_nombre,
      COALESCE(p.stock_vinculado_id, p.id) as stock_id,
      p.stock_minimo,
      p.imagen_url,
      p.activo,
      p.created_at,
      p.updated_at,
      c.id as categoria_id,
      c.nombre as categoria_nombre,
      d.id as destino_id,
      d.nombre as destino_nombre
    FROM productos p
    INNER JOIN categorias c ON p.categoria_id = c.id
    INNER JOIN destinos d ON p.destino_id = d.id
    LEFT JOIN productos pv ON p.stock_vinculado_id = pv.id
  `;

  const condiciones = [];
  const valores = [];

  // Filtrar por activo
  if (filtros.activo !== undefined) {
    condiciones.push('p.activo = ?');
    valores.push(filtros.activo);
  }

  // Filtrar por categoría
  if (filtros.categoria_id) {
    condiciones.push('p.categoria_id = ?');
    valores.push(filtros.categoria_id);
  }

  // Filtrar por destino
  if (filtros.destino_id) {
    condiciones.push('p.destino_id = ?');
    valores.push(filtros.destino_id);
  }

  // Filtrar por búsqueda de texto
  if (filtros.busqueda) {
    condiciones.push('(p.nombre ILIKE ? OR p.ingredientes ILIKE ?)');
    const busqueda = `%${filtros.busqueda}%`;
    valores.push(busqueda, busqueda);
  }

  // Agregar condiciones WHERE
  if (condiciones.length > 0) {
    query += ' WHERE ' + condiciones.join(' AND ');
  }

  query += ' ORDER BY p.nombre ASC';

  const [rows] = await pool.query(query, valores);
  return rows;
};

/**
 * Obtener producto por ID
 */
const obtenerPorId = async (id) => {
  const query = `
    SELECT 
      p.id,
      p.nombre,
      p.descripcion,
      p.ingredientes,
      p.precio,
      COALESCE(pv.stock, p.stock) as stock,
      p.stock as stock_propio,
      p.stock_vinculado_id,
      pv.nombre as stock_vinculado_nombre,
      COALESCE(p.stock_vinculado_id, p.id) as stock_id,
      p.stock_minimo,
      p.imagen_url,
      p.activo,
      p.created_at,
      p.updated_at,
      c.id as categoria_id,
      c.nombre as categoria_nombre,
      d.id as destino_id,
      d.nombre as destino_nombre
    FROM productos p
    INNER JOIN categorias c ON p.categoria_id = c.id
    INNER JOIN destinos d ON p.destino_id = d.id
    LEFT JOIN productos pv ON p.stock_vinculado_id = pv.id
    WHERE p.id = ?
  `;

  const [rows] = await pool.query(query, [id]);
  return rows[0];
};

/**
 * Obtener acompañamientos de un producto (CORREGIDO PARA STOCK VINCULADO)
 */
const obtenerAcompanamientos = async (productoId) => {
  const query = `
    SELECT 
      a.id,
      a.nombre,
      a.categoria,
      a.activo,
      a.producto_vinculado_id,
      -- MAGIA AQUÍ: Si tiene producto vinculado, usamos SU stock. Si no, el del acompañamiento.
      -- Stock efectivo: el del producto vinculado (o del producto al que ESE
      -- descuenta), o el propio si no hay vínculo. stock_id = de quién se descuenta.
      COALESCE(p_link2.stock, p_link.stock, a.stock) as stock,
      COALESCE(p_link.stock_vinculado_id, a.producto_vinculado_id) as stock_id
    FROM acompanamientos a
    INNER JOIN productos_acompanamientos pa ON a.id = pa.acompanamiento_id
    -- Hacemos JOIN con productos para leer el stock vinculado si existe
    LEFT JOIN productos p_link ON a.producto_vinculado_id = p_link.id
    LEFT JOIN productos p_link2 ON p_link.stock_vinculado_id = p_link2.id
    WHERE pa.producto_id = ? AND a.activo = TRUE
    ORDER BY a.categoria, a.nombre
  `;

  const [rows] = await pool.query(query, [productoId]);
  return rows;
};

/**
 * Acompañamientos de VARIOS productos en una sola consulta.
 * Devuelve Map productoId → [acompañamientos]. Reemplaza el patrón N+1
 * (una query por producto) de los listados.
 */
const obtenerAcompanamientosPorProductos = async (productoIds) => {
  const mapa = new Map();
  if (productoIds.length === 0) return mapa;

  const query = `
    SELECT 
      pa.producto_id,
      a.id,
      a.nombre,
      a.categoria,
      a.activo,
      a.producto_vinculado_id,
      -- Stock efectivo: el del producto vinculado (o del producto al que ESE
      -- descuenta), o el propio si no hay vínculo. stock_id = de quién se descuenta.
      COALESCE(p_link2.stock, p_link.stock, a.stock) as stock,
      COALESCE(p_link.stock_vinculado_id, a.producto_vinculado_id) as stock_id
    FROM acompanamientos a
    INNER JOIN productos_acompanamientos pa ON a.id = pa.acompanamiento_id
    LEFT JOIN productos p_link ON a.producto_vinculado_id = p_link.id
    LEFT JOIN productos p_link2 ON p_link.stock_vinculado_id = p_link2.id
    WHERE pa.producto_id IN (?) AND a.activo = TRUE
    ORDER BY a.categoria, a.nombre
  `;

  const [rows] = await pool.query(query, [productoIds]);
  rows.forEach(({ producto_id, ...acomp }) => {
    if (!mapa.has(producto_id)) mapa.set(producto_id, []);
    mapa.get(producto_id).push(acomp);
  });
  return mapa;
};

/**
 * Crear un nuevo producto
 */
const crear = async (producto) => {
  const query = `
    INSERT INTO productos (
      nombre, descripcion, ingredientes, precio, stock, stock_minimo,
      categoria_id, destino_id, activo, stock_vinculado_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const valores = [
    producto.nombre,
    producto.descripcion || null,
    producto.ingredientes || null,
    producto.precio,
    producto.stock || 0,
    producto.stock_minimo || 5,
    producto.categoria_id,
    producto.destino_id,
    producto.activo !== undefined ? producto.activo : true,
    producto.stock_vinculado_id || null
  ];

  const [result] = await pool.query(query, valores);
  return result.insertId;
};

/**
 * Actualizar un producto
 */
const actualizar = async (id, producto) => {
  const campos = [];
  const valores = [];

  if (producto.nombre !== undefined) {
    campos.push('nombre = ?');
    valores.push(producto.nombre);
  }
  if (producto.descripcion !== undefined) {
    campos.push('descripcion = ?');
    valores.push(producto.descripcion);
  }
  if (producto.ingredientes !== undefined) {
    campos.push('ingredientes = ?');
    valores.push(producto.ingredientes);
  }
  if (producto.precio !== undefined) {
    campos.push('precio = ?');
    valores.push(producto.precio);
  }
  if (producto.stock !== undefined) {
    campos.push('stock = ?');
    valores.push(producto.stock);
  }
  if (producto.stock_minimo !== undefined) {
    campos.push('stock_minimo = ?');
    valores.push(producto.stock_minimo);
  }
  if (producto.categoria_id !== undefined) {
    campos.push('categoria_id = ?');
    valores.push(producto.categoria_id);
  }
  if (producto.destino_id !== undefined) {
    campos.push('destino_id = ?');
    valores.push(producto.destino_id);
  }
  if (producto.activo !== undefined) {
    campos.push('activo = ?');
    valores.push(producto.activo);
  }
  if (producto.stock_vinculado_id !== undefined) {
    campos.push('stock_vinculado_id = ?');
    valores.push(producto.stock_vinculado_id || null);
  }
  if (producto.imagen_url !== undefined) {
    campos.push('imagen_url = ?');
    valores.push(producto.imagen_url);
  }

  // Sin campos de producto (p. ej. solo se cambian acompañamientos): nada que hacer.
  // Antes lanzaba un Error genérico que terminaba en un 500.
  if (campos.length === 0) {
    return false;
  }

  valores.push(id);

  const query = `UPDATE productos SET ${campos.join(', ')} WHERE id = ?`;
  const [result] = await pool.query(query, valores);
  
  return result.affectedRows > 0;
};

/**
 * Actualizar solo la imagen de un producto
 */
const actualizarImagen = async (id, imagenUrl) => {
  const query = `UPDATE productos SET imagen_url = ? WHERE id = ?`;
  const [result] = await pool.query(query, [imagenUrl, id]);
  return result.affectedRows > 0;
};

/**
 * Actualizar solo el stock de un producto
 */
const actualizarStock = async (id, nuevoStock) => {
  const query = `UPDATE productos SET stock = ? WHERE id = ?`;
  const [result] = await pool.query(query, [nuevoStock, id]);
  return result.affectedRows > 0;
};

/**
 * Incrementar o decrementar stock
 */
const ajustarStock = async (id, cantidad) => {
  const query = `
    UPDATE productos 
    SET stock = stock + ? 
    WHERE id = ? AND stock + ? >= 0
  `;
  const [result] = await pool.query(query, [cantidad, id, cantidad]);
  return result.affectedRows > 0;
};

/**
 * Eliminar producto (soft delete)
 */
const eliminar = async (id) => {
  const query = `UPDATE productos SET activo = FALSE WHERE id = ?`;
  const [result] = await pool.query(query, [id]);
  return result.affectedRows > 0;
};

/**
 * Eliminar producto permanentemente
 */
const eliminarPermanente = async (id) => {
  const query = `DELETE FROM productos WHERE id = ?`;
  const [result] = await pool.query(query, [id]);
  return result.affectedRows > 0;
};

/**
 * Asignar acompañamientos a un producto
 */
const asignarAcompanamientos = async (productoId, acompanamientosIds) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    // Eliminar acompañamientos existentes
    await connection.query(
      'DELETE FROM productos_acompanamientos WHERE producto_id = ?',
      [productoId]
    );

    // Insertar nuevos acompañamientos
    if (acompanamientosIds && acompanamientosIds.length > 0) {
      const valores = acompanamientosIds.map(acompId => [productoId, acompId]);
      await connection.query(
        'INSERT INTO productos_acompanamientos (producto_id, acompanamiento_id) VALUES ?',
        [valores]
      );
    }

    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * Datos mínimos para validar vínculos de stock
 */
const obtenerInfoVinculo = async (id) => {
  const [rows] = await pool.query('SELECT id, nombre, stock_vinculado_id FROM productos WHERE id = ?', [id]);
  return rows[0];
};

/**
 * ¿Algún producto descuenta su stock de este?
 */
const esDestinoDeVinculo = async (id) => {
  const [rows] = await pool.query('SELECT 1 FROM productos WHERE stock_vinculado_id = ? LIMIT 1', [id]);
  return rows.length > 0;
};

/**
 * Verificar si un producto existe
 */
const existe = async (id) => {
  const query = `SELECT id FROM productos WHERE id = ?`;
  const [rows] = await pool.query(query, [id]);
  return rows.length > 0;
};

/**
 * Obtener productos con stock bajo
 */
const obtenerConStockBajo = async () => {
  const query = `
    SELECT 
      p.id,
      p.nombre,
      p.stock,
      p.stock_minimo,
      c.nombre as categoria_nombre,
      d.nombre as destino_nombre
    FROM productos p
    INNER JOIN categorias c ON p.categoria_id = c.id
    INNER JOIN destinos d ON p.destino_id = d.id
    WHERE p.stock <= p.stock_minimo AND p.activo = TRUE AND p.stock_vinculado_id IS NULL
    ORDER BY (p.stock - p.stock_minimo) ASC
  `;

  const [rows] = await pool.query(query);
  return rows;
};

module.exports = {
  obtenerTodos,
  obtenerPorId,
  obtenerAcompanamientos,
  obtenerAcompanamientosPorProductos,
  crear,
  actualizar,
  actualizarImagen,
  actualizarStock,
  ajustarStock,
  eliminar,
  eliminarPermanente,
  asignarAcompanamientos,
  existe,
  obtenerInfoVinculo,
  esDestinoDeVinculo,
  obtenerConStockBajo
};