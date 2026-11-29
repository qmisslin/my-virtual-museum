export class TextureCompressor {
    static ENABLED = true;

    static MAX_SIZE = 256;
    static WEBP_QUALITY = 0.80;

    static DATA_MAX_SIZE = 256;
    static COMPRESS_DATA_TEXTURES = true;

    static LIGHTMAP_EXTENSION = 'EXT_museum_lightmap';
    static WEBP_EXTENSION = 'EXT_texture_webp';

    static COLOR_TEXTURE_PROPERTIES = new Set([
        'baseColorTexture',
        'emissiveTexture',
        'diffuseTexture',
        'sheenColorTexture',
        'specularColorTexture',
        'diffuseTransmissionColorTexture'
    ]);

    static align(value) {
        return Math.ceil(value / 4) * 4;
    }

    static parse(buffer) {
        const view = new DataView(buffer);

        if (
            buffer.byteLength < 12 ||
            view.getUint32(0, true) !== 0x46546c67
        ) {
            throw new Error('Invalid GLB header');
        }

        if (view.getUint32(4, true) !== 2) {
            throw new Error('Unsupported GLB version');
        }

        const length = view.getUint32(8, true);

        if (length !== buffer.byteLength) {
            throw new Error('Invalid GLB length');
        }

        let offset = 12;
        let json = null;
        let bin = null;

        while (offset + 8 <= length) {
            const chunkLength = view.getUint32(
                offset,
                true
            );

            const chunkType = view.getUint32(
                offset + 4,
                true
            );

            offset += 8;

            if (offset + chunkLength > length) {
                throw new Error('Invalid GLB chunk');
            }

            const bytes = new Uint8Array(
                buffer,
                offset,
                chunkLength
            );

            if (chunkType === 0x4e4f534a) {
                json = JSON.parse(
                    new TextDecoder().decode(bytes)
                );
            } else if (chunkType === 0x004e4942) {
                bin = bytes;
            } else {
                throw new Error(
                    'Unsupported GLB chunk type'
                );
            }

            offset += chunkLength;
        }

        if (!json || !bin) {
            throw new Error('Missing GLB JSON or BIN chunk');
        }

        if (json.buffers?.length !== 1 || json.buffers[0].uri) {
            throw new Error(
                'Only self-contained GLB files are supported'
            );
        }

        return { json, bin };
    }

    static getProtectedImages(json) {
        const protectedImages = new Set();

        const protectTexture = (index) => {
            const texture = json.textures?.[index];

            if (!texture) return;

            if (Number.isInteger(texture.source)) {
                protectedImages.add(texture.source);
            }

            for (const extension of Object.values(
                texture.extensions ?? {}
            )) {
                if (Number.isInteger(extension.source)) {
                    protectedImages.add(extension.source);
                }
            }
        };

        const lightmaps =
            json.extensions?.[this.LIGHTMAP_EXTENSION];

        for (const texture of lightmaps?.textures ?? []) {
            protectTexture(texture.index);
        }

        // Protect legacy single-page lightmaps.
        for (const material of json.materials ?? []) {
            const extension =
                material.extensions?.[this.LIGHTMAP_EXTENSION];

            if (extension?.lightMap) {
                protectTexture(extension.lightMap.index);
            }
        }

        // Protect textures already using alternative image formats.
        for (const [index, texture] of (json.textures ?? []).entries()) {
            if (Object.keys(texture.extensions ?? {}).length) {
                protectTexture(index);
            }
        }

        return protectedImages;
    }

    static getTextureUsage(json) {
        const usage = new Map();

        const register = (index, type) => {
            if (!usage.has(index)) {
                usage.set(index, new Set());
            }

            usage.get(index).add(type);
        };

        const traverse = (object) => {
            if (!object || typeof object !== 'object') {
                return;
            }

            for (const [name, value] of Object.entries(object)) {
                if (
                    /texture$/i.test(name) &&
                    Number.isInteger(value?.index)
                ) {
                    const type =
                        this.COLOR_TEXTURE_PROPERTIES.has(name)
                            ? 'color'
                            : 'data';

                    register(value.index, type);
                }

                if (value && typeof value === 'object') {
                    traverse(value);
                }
            }
        };

        for (const material of json.materials ?? []) {
            traverse(material);
        }

        return usage;
    }

    static getImageTextures(json) {
        const references = new Map();

        for (const [index, texture] of (json.textures ?? []).entries()) {
            if (!Number.isInteger(texture.source)) {
                continue;
            }

            if (!references.has(texture.source)) {
                references.set(texture.source, []);
            }

            references.get(texture.source).push(index);
        }

        return references;
    }

    static isColorImage(textureIndices, usage) {
        return (
            textureIndices.length > 0 &&
            textureIndices.every((index) => {
                const types = usage.get(index);

                return (
                    types?.has('color') &&
                    !types.has('data')
                );
            })
        );
    }

    static getImageBytes(json, bin, image) {
        if (image.bufferView === undefined) {
            return null;
        }

        const definition = json.bufferViews[image.bufferView];

        if (!definition || definition.buffer !== 0) {
            return null;
        }

        const start = definition.byteOffset ?? 0;
        const end = start + definition.byteLength;

        if (start < 0 || end > bin.byteLength) {
            throw new Error('Invalid image buffer range');
        }

        return bin.subarray(start, end);
    }

    static canvasToBlob(canvas, mimeType, quality) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(
                (blob) => {
                    if (!blob) {
                        reject(
                            new Error(`Unable to encode ${mimeType}`)
                        );

                        return;
                    }

                    resolve(blob);
                },
                mimeType,
                quality
            );
        });
    }

    static async compressImage(bytes, mimeType, color) {
        const source = new Blob(
            [bytes],
            { type: mimeType }
        );

        const bitmap = await createImageBitmap(source, {
            colorSpaceConversion: color ? 'default' : 'none',
            premultiplyAlpha: 'none'
        });

        try {
            const maxSize = color
                ? this.MAX_SIZE
                : this.DATA_MAX_SIZE;

            const scale = maxSize > 0
                ? Math.min(
                    1,
                    maxSize / Math.max(bitmap.width, bitmap.height)
                )
                : 1;

            const width = Math.max(
                1,
                Math.round(bitmap.width * scale)
            );

            const height = Math.max(
                1,
                Math.round(bitmap.height * scale)
            );

            const resized =
                width !== bitmap.width ||
                height !== bitmap.height;

            if (!color && !resized) {
                return null;
            }

            const canvas = document.createElement('canvas');

            canvas.width = width;
            canvas.height = height;

            const context = canvas.getContext('2d', {
                alpha: true
            });

            if (!context) {
                throw new Error('Unable to create image canvas');
            }

            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';

            context.drawImage(
                bitmap,
                0,
                0,
                width,
                height
            );

            let result;

            if (color) {
                const webp = await this.canvasToBlob(
                    canvas,
                    'image/webp',
                    this.WEBP_QUALITY
                );

                const png = await this.canvasToBlob(
                    canvas,
                    'image/png'
                );

                // Prefer WebP only when supported and smaller.
                result = (
                    webp.type === 'image/webp' &&
                    webp.size < png.size
                )
                    ? webp
                    : png;
            } else {
                // Avoid lossy compression of material data.
                result = await this.canvasToBlob(
                    canvas,
                    'image/png'
                );
            }

            // Keep the original when no useful compression is achieved.
            if (!resized && result.size >= source.size) {
                return null;
            }

            return {
                bytes: new Uint8Array(
                    await result.arrayBuffer()
                ),

                mimeType: result.type,

                originalWidth: bitmap.width,
                originalHeight: bitmap.height,

                width,
                height
            };
        } finally {
            bitmap.close();
        }
    }

    static enableWebPExtension(json, texture, imageIndex) {
        texture.extensions ??= {};

        texture.extensions[this.WEBP_EXTENSION] = {
            source: imageIndex
        };

        // Do not retain a duplicate PNG/JPEG fallback.
        delete texture.source;

        json.extensionsUsed ??= [];
        json.extensionsRequired ??= [];

        if (!json.extensionsUsed.includes(this.WEBP_EXTENSION)) {
            json.extensionsUsed.push(
                this.WEBP_EXTENSION
            );
        }

        if (!json.extensionsRequired.includes(this.WEBP_EXTENSION)) {
            json.extensionsRequired.push(
                this.WEBP_EXTENSION
            );
        }
    }

    static validateBufferViews(json, bin) {
        const ranges = [];

        for (const definition of json.bufferViews ?? []) {
            if (definition.buffer !== 0) {
                throw new Error('Unsupported external buffer');
            }

            if (definition.extensions?.EXT_meshopt_compression) {
                throw new Error(
                    'Meshopt-compressed buffers are not supported'
                );
            }

            const start = definition.byteOffset ?? 0;
            const end = start + definition.byteLength;

            if (
                start < 0 ||
                end < start ||
                end > bin.byteLength
            ) {
                throw new Error('Invalid buffer view range');
            }

            ranges.push({ start, end });
        }

        ranges.sort((a, b) => a.start - b.start);

        for (let i = 1; i < ranges.length; i++) {
            if (ranges[i].start < ranges[i - 1].end) {
                throw new Error(
                    'Overlapping buffer views are not supported'
                );
            }
        }
    }

    static rebuildBinary(json, bin, replacements) {
        const chunks = [];

        let offset = 0;

        for (const [index, definition] of json.bufferViews.entries()) {
            const originalOffset =
                definition.byteOffset ?? 0;

            const originalLength =
                definition.byteLength;

            const bytes = replacements.get(index) ??
                bin.subarray(
                    originalOffset,
                    originalOffset + originalLength
                );

            offset = this.align(offset);

            definition.byteOffset = offset;
            definition.byteLength = bytes.byteLength;

            chunks.push({
                offset,
                bytes
            });

            offset += bytes.byteLength;
        }

        const length = this.align(offset);
        const output = new Uint8Array(length);

        for (const chunk of chunks) {
            output.set(
                chunk.bytes,
                chunk.offset
            );
        }

        json.buffers[0].byteLength = length;

        return output;
    }

    static buildGLB(json, bin) {
        const encoded = new TextEncoder().encode(
            JSON.stringify(json)
        );

        const jsonLength = this.align(encoded.byteLength);
        const binLength = this.align(bin.byteLength);

        const totalLength =
            12 +
            8 + jsonLength +
            8 + binLength;

        const buffer = new ArrayBuffer(totalLength);

        const view = new DataView(buffer);
        const bytes = new Uint8Array(buffer);

        // GLB header.
        view.setUint32(0, 0x46546c67, true);
        view.setUint32(4, 2, true);
        view.setUint32(8, totalLength, true);

        // JSON chunk.
        view.setUint32(12, jsonLength, true);
        view.setUint32(16, 0x4e4f534a, true);

        bytes.fill(
            0x20,
            20,
            20 + jsonLength
        );

        bytes.set(encoded, 20);

        // BIN chunk.
        const binOffset = 20 + jsonLength;

        view.setUint32(
            binOffset,
            binLength,
            true
        );

        view.setUint32(
            binOffset + 4,
            0x004e4942,
            true
        );

        bytes.set(bin, binOffset + 8);

        return buffer;
    }

    static async compress(buffer, report = null) {
        if (!this.ENABLED) {
            return buffer;
        }

        const { json, bin } = this.parse(buffer);

        this.validateBufferViews(json, bin);

        const images = json.images ?? [];
        const textures = json.textures ?? [];

        const protectedImages =
            this.getProtectedImages(json);

        const usage =
            this.getTextureUsage(json);

        const imageTextures =
            this.getImageTextures(json);

        const replacements = new Map();
        const statistics = [];

        const imageViewUsage = new Map();
        const accessorViews = new Set();

        for (const accessor of json.accessors ?? []) {
            if (Number.isInteger(accessor.bufferView)) {
                accessorViews.add(accessor.bufferView);
            }

            if (accessor.sparse) {
                accessorViews.add(
                    accessor.sparse.indices.bufferView
                );

                accessorViews.add(
                    accessor.sparse.values.bufferView
                );
            }
        }

        for (const image of images) {
            if (image.bufferView === undefined) {
                continue;
            }

            imageViewUsage.set(
                image.bufferView,
                (imageViewUsage.get(image.bufferView) ?? 0) + 1
            );
        }

        for (const [index, image] of images.entries()) {
            if (protectedImages.has(index)) {
                continue;
            }

            if (
                image.mimeType !== 'image/png' &&
                image.mimeType !== 'image/jpeg'
            ) {
                continue;
            }

            if (
                imageViewUsage.get(image.bufferView) !== 1 ||
                accessorViews.has(image.bufferView)
            ) {
                continue;
            }

            const textureIndices =
                imageTextures.get(index) ?? [];

            if (!textureIndices.length) {
                continue;
            }

            const color = this.isColorImage(
                textureIndices,
                usage
            );

            if (!color && !this.COMPRESS_DATA_TEXTURES) {
                continue;
            }

            const original = this.getImageBytes(
                json,
                bin,
                image
            );

            if (!original) {
                continue;
            }

            report?.(
                `Compressing texture ${index + 1}/${images.length}...`
            );

            let result;

            try {
                result = await this.compressImage(
                    original,
                    image.mimeType,
                    color
                );
            } catch (error) {
                console.warn(
                    `[Museum] Unable to compress image ${index}`,
                    error
                );

                continue;
            }

            if (!result) {
                continue;
            }

            replacements.set(
                image.bufferView,
                result.bytes
            );

            image.mimeType = result.mimeType;

            if (result.mimeType === 'image/webp') {
                for (const textureIndex of textureIndices) {
                    this.enableWebPExtension(
                        json,
                        textures[textureIndex],
                        index
                    );
                }
            }

            statistics.push({
                image: index,
                name: image.name ?? `Image ${index}`,
                type: color ? 'color' : 'data',

                originalSize:
                    `${result.originalWidth}x${result.originalHeight}`,

                compressedSize:
                    `${result.width}x${result.height}`,

                format: result.mimeType,

                originalKiB:
                    (original.byteLength / 1024).toFixed(2),

                compressedKiB:
                    (result.bytes.byteLength / 1024).toFixed(2),

                reduction: `${(
                    (
                        1 -
                        result.bytes.byteLength /
                        original.byteLength
                    ) * 100
                ).toFixed(1)}%`
            });

            await new Promise(requestAnimationFrame);
        }

        if (!replacements.size) {
            console.info(
                '[Museum] No textures required compression'
            );

            return buffer;
        }

        const compressedBin = this.rebuildBinary(
            json,
            bin,
            replacements
        );

        const result = this.buildGLB(
            json,
            compressedBin
        );

        console.table(statistics);

        console.info('[Museum] GLB texture compression', {
            compressedImages: statistics.length,
            protectedImages: protectedImages.size,

            originalMiB:
                (buffer.byteLength / 1024 ** 2).toFixed(3),

            compressedMiB:
                (result.byteLength / 1024 ** 2).toFixed(3),

            reduction: `${(
                (
                    1 -
                    result.byteLength /
                    buffer.byteLength
                ) * 100
            ).toFixed(2)}%`
        });

        return result;
    }
}