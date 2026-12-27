// 纯 JS PNG 编码器：RGBA 像素 → PNG ArrayBuffer。
// 无压缩存储（deflate stored 块），不依赖任何平台 API，
// 在开发者工具 / 真机 / Node 测试环境均可确定性运行。
// 用途：devtools 下 canvas 显示合成器丢弃路径填充，把
// getImageData 回读的后备缓冲编码成 PNG 交给 <image> 显示。

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes, start, end) {
    let c = 0xFFFFFFFF;
    for (let i = start; i < end; i += 1) {
        c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function putU32(dst, offset, value) {
    dst[offset] = (value >>> 24) & 255;
    dst[offset + 1] = (value >>> 16) & 255;
    dst[offset + 2] = (value >>> 8) & 255;
    dst[offset + 3] = value & 255;
}

/* 写一个 PNG chunk：长度 + 类型 + 数据 + CRC32(类型+数据)。返回下一偏移。 */
function writeChunk(dst, offset, type, data, dataStart, dataEnd) {
    const len = dataEnd - dataStart;
    putU32(dst, offset, len);
    for (let i = 0; i < 4; i += 1) {
        dst[offset + 4 + i] = type.charCodeAt(i);
    }
    dst.set(data.subarray(dataStart, dataEnd), offset + 8);
    const crc = crc32(dst, offset + 4, offset + 8 + len);
    putU32(dst, offset + 8 + len, crc);
    return offset + 12 + len;
}

/* width/height：像素尺寸；rgba：长度 width*height*4 的 RGBA 字节。
 * 返回 ArrayBuffer（可直接交给 FileSystemManager.writeFile）。 */
function encodePng(width, height, rgba) {
    const stride = width * 4;
    const rawLen = height * (stride + 1);
    const blockCount = Math.ceil(rawLen / 65535);
    const zLen = 2 + blockCount * 5 + rawLen + 4;
    const total = 8 + 25 + (12 + zLen) + 12;
    const png = new Uint8Array(total);
    let o = 0;

    // 签名
    const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i += 1) {
        png[o + i] = SIGNATURE[i];
    }
    o += 8;

    // IHDR：宽、高、位深 8、颜色类型 6(RGBA)、压缩/过滤/隔行 0
    const ihdr = new Uint8Array(13);
    putU32(ihdr, 0, width);
    putU32(ihdr, 4, height);
    ihdr[8] = 8;
    ihdr[9] = 6;
    o = writeChunk(png, o, 'IHDR', ihdr, 0, 13);

    // 原始扫描线流：每行 = 1 字节 filter(0 None) + RGBA
    const raw = new Uint8Array(rawLen);
    for (let r = 0; r < height; r += 1) {
        raw[r * (stride + 1)] = 0;
        raw.set(rgba.subarray(r * stride, (r + 1) * stride), r * (stride + 1) + 1);
    }

    // IDAT：zlib 流 = 头 0x78 0x01 + stored 块 + adler32
    const idat = new Uint8Array(zLen);
    let z = 0;
    idat[z] = 0x78;
    idat[z + 1] = 0x01;
    z += 2;
    let src = 0;
    for (let block = 0; block < blockCount; block += 1) {
        const len = Math.min(65535, rawLen - block * 65535);
        idat[z] = block === blockCount - 1 ? 1 : 0;    // BFINAL + BTYPE=00(存储)
        idat[z + 1] = len & 255;
        idat[z + 2] = (len >>> 8) & 255;
        idat[z + 3] = (~len) & 255;
        idat[z + 4] = ((~len) >>> 8) & 255;
        z += 5;
        // 原生块拷贝（memcpy）替代逐字节赋值：stored 块只搬运不改写，
        // 大图下这一层循环本身也是可观的开销。
        idat.set(raw.subarray(src, src + len), z);
        z += len;
        src += len;
    }
    // adler32 校验范围 = deflate 解压后的原始流。
    // 延迟取模：加法的模运算可以往后推，只要中间值不溢出 uint32。
    // 每 4096 字节归一次模（4096×255×4097/2 ≈ 2.1e9 < 2^32），
    // 逐字节两次 % 65521 除法降为每 4096 字节两次，真机上更省。
    let adA = 1;
    let adB = 0;
    let chunkN = 0;
    for (let i = 0; i < rawLen; i += 1) {
        adA += raw[i];
        adB += adA;
        chunkN += 1;
        if (chunkN === 4096) {
            adA %= 65521;
            adB %= 65521;
            chunkN = 0;
        }
    }
    adA %= 65521;
    adB %= 65521;
    putU32(idat, z, ((adB << 16) | adA) >>> 0);
    z += 4;
    o = writeChunk(png, o, 'IDAT', idat, 0, zLen);

    // IEND
    o = writeChunk(png, o, 'IEND', idat, 0, 0);

    return png.buffer;
}

module.exports = { encodePng, crc32 };
