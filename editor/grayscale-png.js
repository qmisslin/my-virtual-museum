export class GrayscalePNG {
    static crc32(bytes) {
        let crc = 0xffffffff;

        for (const value of bytes) {
            crc ^= value;

            for (let i = 0; i < 8; i++) {
                crc = (crc >>> 1) ^
                    (crc & 1 ? 0xedb88320 : 0);
            }
        }

        return (crc ^ 0xffffffff) >>> 0;
    }

    static createPNGChunk(name, payload) {
        const bytes = new Uint8Array(
            payload.length + 12
        );

        const view = new DataView(bytes.buffer);

        view.setUint32(
            0,
            payload.length,
            false
        );

        for (let i = 0; i < 4; i++) {
            bytes[i + 4] = name.charCodeAt(i);
        }

        bytes.set(payload, 8);

        view.setUint32(
            bytes.length - 4,

            GrayscalePNG.crc32(
                bytes.subarray(4, bytes.length - 4)
            ),

            false
        );

        return bytes;
    }

    static paethPredictor(a, b, c) {
        const p = a + b - c;

        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);

        if (pa <= pb && pa <= pc) return a;
        if (pb <= pc) return b;

        return c;
    }

    static async encode(texture) {
        const {
            data,
            width,
            height
        } = texture.image;

        const grayscale = new Uint8Array(
            width * height
        );

        // Extract the red channel from the temporary RGBA framebuffer.
        for (let i = 0; i < grayscale.length; i++) {
            grayscale[i] = data[i * 4];
        }

        const rows = new Uint8Array(
            height * (width + 1)
        );

        const filters = Array.from(
            { length: 5 },
            () => new Uint8Array(width)
        );

        // Select the best PNG filter independently for every scanline.
        for (let y = 0; y < height; y++) {
            const scores = new Float64Array(5);

            for (let x = 0; x < width; x++) {
                const index = y * width + x;

                const current = grayscale[index];

                const left = x > 0
                    ? grayscale[index - 1]
                    : 0;

                const above = y > 0
                    ? grayscale[index - width]
                    : 0;

                const upperLeft = x > 0 && y > 0
                    ? grayscale[index - width - 1]
                    : 0;

                const predictors = [
                    0,
                    left,
                    above,
                    Math.floor((left + above) / 2),
                    GrayscalePNG.paethPredictor(
                        left,
                        above,
                        upperLeft
                    )
                ];

                for (let filter = 0; filter < 5; filter++) {
                    const value = (
                        current - predictors[filter]
                    ) & 255;

                    filters[filter][x] = value;

                    scores[filter] += Math.min(
                        value,
                        256 - value
                    );
                }
            }

            let bestFilter = 0;

            for (let filter = 1; filter < 5; filter++) {
                if (scores[filter] < scores[bestFilter]) {
                    bestFilter = filter;
                }
            }

            const offset = y * (width + 1);

            rows[offset] = bestFilter;

            rows.set(
                filters[bestFilter],
                offset + 1
            );
        }

        const compressed = new Uint8Array(
            await new Response(
                new Blob([rows])
                    .stream()
                    .pipeThrough(
                        new CompressionStream('deflate')
                    )
            ).arrayBuffer()
        );

        const header = new Uint8Array(13);

        const view = new DataView(header.buffer);

        view.setUint32(0, width, false);
        view.setUint32(4, height, false);

        header[8] = 8;

        // PNG color type 0: grayscale without alpha.
        header[9] = 0;

        header[10] = 0;
        header[11] = 0;
        header[12] = 0;

        const signature = new Uint8Array([
            137, 80, 78, 71, 13, 10, 26, 10
        ]);

        return new Blob([
            signature,

            GrayscalePNG.createPNGChunk(
                'IHDR',
                header
            ),

            GrayscalePNG.createPNGChunk(
                'sRGB',
                new Uint8Array([0])
            ),

            GrayscalePNG.createPNGChunk(
                'IDAT',
                compressed
            ),

            GrayscalePNG.createPNGChunk(
                'IEND',
                new Uint8Array()
            )
        ], {
            type: 'image/png'
        });
    }
}
