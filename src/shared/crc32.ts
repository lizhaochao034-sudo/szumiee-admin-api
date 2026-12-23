// 校验 ZIP 中未压缩条目的原始字节，供证书下载与课程导入共用。
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;

    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});

// @param bytes 归档条目解压后的完整字节。
// @returns ZIP 目录所用的无符号 CRC32。
export function crc32(bytes: Uint8Array) {
    let crc = 0xffffffff;

    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
