const sharp = require("sharp");

async function makeThumbnailJpeg(buffer) {
  return sharp(buffer)
    .rotate()
    .resize(256, 256, { fit: "inside" })
    .jpeg({ quality: 80 })
    .toBuffer();
}

module.exports = { makeThumbnailJpeg };
