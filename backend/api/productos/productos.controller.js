const productosModel = require('./productos.model');
const { generarYGuardarImagen, guardarImagenSubida } = require('./imagenIA.service');
const { MENSAJES_ERROR, MENSAJES_EXITO } = require('../utils/constants');

/**
 * Agrega a cada producto su lista de acompañamientos con UNA sola consulta.
 */
const adjuntarAcompanamientos = async (productos) => {
  const mapa = await productosModel.obtenerAcompanamientosPorProductos(productos.map(p => p.id));
  return productos.map(producto => ({ producto, acompanamientos: mapa.get(producto.id) || [] }));
};

/**
 * Valida precio/stock numéricos. Devuelve un mensaje de error o null.
 */
const validarNumerosProducto = ({ precio, stock, stock_minimo }) => {
  if (precio !== undefined && !(Number(precio) > 0)) return 'El precio debe ser un número mayor a 0';
  for (const [campo, valor] of [['stock', stock], ['stock_minimo', stock_minimo]]) {
    if (valor !== undefined && valor !== '' && !(Number.isInteger(Number(valor)) && Number(valor) >= 0)) {
      return `El campo ${campo} debe ser un entero mayor o igual a 0`;
    }
  }
  return null;
};

/**
 * Normaliza y valida stock_vinculado_id ("descontar stock de otro producto").
 * Un solo nivel: el destino no puede estar vinculado, y un producto del que
 * otros descuentan no puede vincularse. Devuelve un mensaje de error o null.
 * Si queda vinculado, se ignora el stock propio enviado (no se usa).
 */
const validarVinculoStock = async (productoData, idActual = null) => {
  if (productoData.stock_vinculado_id === undefined) return null;
  const valor = productoData.stock_vinculado_id;
  if (valor === null || valor === '' || valor === 0 || valor === '0') {
    productoData.stock_vinculado_id = null;
    return null;
  }
  const destinoId = Number(valor);
  if (!Number.isInteger(destinoId) || destinoId <= 0) return 'El producto para descontar stock no es válido';
  if (idActual && destinoId === Number(idActual)) return 'Un producto no puede descontar stock de sí mismo';

  const destino = await productosModel.obtenerInfoVinculo(destinoId);
  if (!destino) return 'El producto para descontar stock no existe';
  if (destino.stock_vinculado_id) {
    return `"${destino.nombre}" ya descuenta su stock de otro producto; elegí el producto original`;
  }
  if (idActual && await productosModel.esDestinoDeVinculo(idActual)) {
    return 'Otros productos descuentan stock de este; no puede vincularse a su vez';
  }

  productoData.stock_vinculado_id = destinoId;
  delete productoData.stock;
  return null;
};

/**
 * Obtener todos los productos (público o con filtros)
 * GET /api/productos
 * Query params: activo, categoria_id, destino_id, busqueda
 */
const obtenerTodos = async (req, res, next) => {
  try {
    const filtros = {
      activo: req.query.activo !== undefined ? req.query.activo === 'true' : undefined,
      categoria_id: req.query.categoria_id,
      destino_id: req.query.destino_id,
      busqueda: req.query.busqueda
    };

    const productos = await productosModel.obtenerTodos(filtros);
    const productosConAcompanamientos = (await adjuntarAcompanamientos(productos))
      .map(({ producto, acompanamientos }) => ({ ...producto, acompanamientos }));

    res.json({
      total: productosConAcompanamientos.length,
      productos: productosConAcompanamientos
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Obtener menú público (solo productos activos)
 * GET /api/productos/menu
 */
const obtenerMenu = async (req, res, next) => {
  try {
    const productos = await productosModel.obtenerTodos({ activo: true });

    const menu = (await adjuntarAcompanamientos(productos)).map(({ producto, acompanamientos }) => ({
      id: producto.id,
      nombre: producto.nombre,
      descripcion: producto.descripcion,
      ingredientes: producto.ingredientes,
      precio: producto.precio,
      stock: producto.stock,
      // De qué producto sale el stock (el propio id o el producto vinculado):
      // la caja lo usa para descontar del carrito lo que comparte stock.
      stock_id: producto.stock_id,
      stock_vinculado_id: producto.stock_vinculado_id,
      stock_vinculado_nombre: producto.stock_vinculado_nombre,
      imagen_url: producto.imagen_url,
      categoria: {
        id: producto.categoria_id,
        nombre: producto.categoria_nombre
      },
      destino: {
        id: producto.destino_id,
        nombre: producto.destino_nombre
      },
      acompanamientos
    }));

    res.json({
      total: menu.length,
      menu
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Obtener un producto por ID
 * GET /api/productos/:id
 */
const obtenerPorId = async (req, res, next) => {
  try {
    const { id } = req.params;

    const producto = await productosModel.obtenerPorId(id);

    if (!producto) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    // Obtener acompañamientos
    const acompanamientos = await productosModel.obtenerAcompanamientos(id);

    res.json({
      ...producto,
      acompanamientos
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Crear un nuevo producto (protegido - requiere autenticación)
 * POST /api/productos
 */
const crear = async (req, res, next) => {
  try {
    const { acompanamientos_ids, ...productoData } = req.body;

    // Validaciones básicas
    if (!productoData.nombre || !productoData.precio) {
      return res.status(400).json({
        error: 'Campos requeridos',
        mensaje: 'Nombre y precio son obligatorios'
      });
    }

    const errorNumeros = validarNumerosProducto(productoData);
    if (errorNumeros) {
      return res.status(400).json({ error: 'Datos inválidos', mensaje: errorNumeros });
    }

    const errorVinculo = await validarVinculoStock(productoData);
    if (errorVinculo) {
      return res.status(400).json({ error: 'Vínculo de stock inválido', mensaje: errorVinculo });
    }

    // Crear producto
    const productoId = await productosModel.crear(productoData);

    // Asignar acompañamientos si se proporcionaron
    if (acompanamientos_ids && acompanamientos_ids.length > 0) {
      await productosModel.asignarAcompanamientos(productoId, acompanamientos_ids);
    }

    // Obtener el producto creado completo
    const productoCreado = await productosModel.obtenerPorId(productoId);
    const acompanamientos = await productosModel.obtenerAcompanamientos(productoId);

    res.status(201).json({
      mensaje: MENSAJES_EXITO.PRODUCTO_CREADO,
      producto: {
        ...productoCreado,
        acompanamientos
      }
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Actualizar un producto (protegido)
 * PUT /api/productos/:id
 */
const actualizar = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { acompanamientos_ids, ...productoData } = req.body;

    // Verificar si existe
    const existe = await productosModel.existe(id);
    if (!existe) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    const errorNumeros = validarNumerosProducto(productoData);
    if (errorNumeros) {
      return res.status(400).json({ error: 'Datos inválidos', mensaje: errorNumeros });
    }

    const errorVinculo = await validarVinculoStock(productoData, id);
    if (errorVinculo) {
      return res.status(400).json({ error: 'Vínculo de stock inválido', mensaje: errorVinculo });
    }

    // Actualizar producto
    await productosModel.actualizar(id, productoData);

    // Actualizar acompañamientos si se proporcionaron
    if (acompanamientos_ids !== undefined) {
      await productosModel.asignarAcompanamientos(id, acompanamientos_ids);
    }

    // Obtener producto actualizado
    const productoActualizado = await productosModel.obtenerPorId(id);
    const acompanamientos = await productosModel.obtenerAcompanamientos(id);

    res.json({
      mensaje: MENSAJES_EXITO.PRODUCTO_ACTUALIZADO,
      producto: {
        ...productoActualizado,
        acompanamientos
      }
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Generar (con IA) y guardar la imagen de un producto (protegido)
 * POST /api/productos/:id/generar-imagen
 */
const generarImagen = async (req, res, next) => {
  try {
    const { id } = req.params;

    const producto = await productosModel.obtenerPorId(id);
    if (!producto) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    const imagenUrl = await generarYGuardarImagen({
      productoId: producto.id,
      nombre: producto.nombre,
      descripcion: producto.descripcion
    });

    await productosModel.actualizarImagen(id, imagenUrl);

    res.json({
      mensaje: 'Imagen generada correctamente',
      imagen_url: imagenUrl
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Subir una foto propia para el producto (protegido)
 * POST /api/productos/:id/imagen   body: { imagen: "data:image/jpeg;base64,..." }
 */
const subirImagen = async (req, res, next) => {
  try {
    const { id } = req.params;

    const existe = await productosModel.existe(id);
    if (!existe) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    const imagenUrl = await guardarImagenSubida({ productoId: id, imagen: req.body?.imagen });
    await productosModel.actualizarImagen(id, imagenUrl);

    res.json({
      mensaje: 'Foto guardada correctamente',
      imagen_url: imagenUrl
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Actualizar stock de un producto (protegido)
 * PATCH /api/productos/:id/stock
 */
const actualizarStock = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { stock, ajuste } = req.body;

    // Verificar si existe
    const existe = await productosModel.existe(id);
    if (!existe) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    // Si es un ajuste (+/-)
    if (ajuste !== undefined) {
      if (!Number.isInteger(Number(ajuste))) {
        return res.status(400).json({ error: 'Ajuste inválido', mensaje: 'El ajuste debe ser un número entero' });
      }
      const ajustado = await productosModel.ajustarStock(id, Number(ajuste));
      if (!ajustado) {
        return res.status(400).json({ error: 'Stock inválido', mensaje: 'El ajuste dejaría el stock en negativo' });
      }
    } 
    // Si es un valor absoluto
    else if (stock !== undefined) {
      if (!(Number.isInteger(Number(stock)) && Number(stock) >= 0)) {
        return res.status(400).json({
          error: 'Stock inválido',
          mensaje: 'El stock debe ser un entero mayor o igual a 0'
        });
      }
      await productosModel.actualizarStock(id, stock);
    } 
    else {
      return res.status(400).json({
        error: 'Parámetro requerido',
        mensaje: 'Debes proporcionar "stock" o "ajuste"'
      });
    }

    // Obtener producto actualizado
    const productoActualizado = await productosModel.obtenerPorId(id);

    res.json({
      mensaje: MENSAJES_EXITO.STOCK_ACTUALIZADO,
      producto: productoActualizado
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Eliminar producto (soft delete) (protegido)
 * DELETE /api/productos/:id
 */
const eliminar = async (req, res, next) => {
  try {
    const { id } = req.params;

    // Verificar si existe
    const existe = await productosModel.existe(id);
    if (!existe) {
      return res.status(404).json({
        error: 'Producto no encontrado',
        mensaje: MENSAJES_ERROR.PRODUCTO_NO_ENCONTRADO
      });
    }

    await productosModel.eliminar(id);

    res.json({
      mensaje: MENSAJES_EXITO.PRODUCTO_ELIMINADO
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Obtener productos con stock bajo (protegido)
 * GET /api/productos/stock-bajo
 */
const obtenerStockBajo = async (req, res, next) => {
  try {
    const productos = await productosModel.obtenerConStockBajo();

    res.json({
      total: productos.length,
      productos
    });

  } catch (error) {
    next(error);
  }
};

module.exports = {
  obtenerTodos,
  obtenerMenu,
  obtenerPorId,
  crear,
  actualizar,
  generarImagen,
  subirImagen,
  actualizarStock,
  eliminar,
  obtenerStockBajo
};