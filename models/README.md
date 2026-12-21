# Modelo para quitar fondo

`isnet-u8.onnx` es IS-Net *general use* (Dichotomous Image Segmentation), cuantizado a 8 bits.

- Proyecto original: https://github.com/xuebinqin/DIS (licencia Apache-2.0)
- Exportación ONNX de partida: `isnet-general-use.onnx`, publicada en https://github.com/danielgatis/rembg/releases/tag/v0.0.0
  (SHA-256 `60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a`)
- Cambio respecto al original: pesos cuantizados con
  `onnxruntime.quantization.quantize_dynamic(..., weight_type=QuantType.QUInt8)` (de 179 MB a 46 MB)
- SHA-256 de este archivo: `1f513a69287e05c689834d7a04d10de21bd9dca43565fd5a0e962383a2d58b21`

Se ejecuta en local con ONNX Runtime Web (licencia MIT). Ninguna imagen sale del equipo.
