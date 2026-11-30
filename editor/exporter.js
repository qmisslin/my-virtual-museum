import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { LightmapRenderer } from './lightmap.js';
import { GrayscalePNG } from './grayscale-png.js';

export class MuseumExporter {
    static EXTENSION = 'EXT_museum_lightmap';

    static async writeLightmapTexture(writer, page) {
        const png = await GrayscalePNG.encode(
            page.texture
        );

        // Embed the original grayscale PNG without canvas re-encoding.
        const bufferView = await writer.processBufferViewImage(
            png
        );

        writer.json.images ??= [];
        writer.json.textures ??= [];

        const imageIndex = writer.json.images.push({
            name: page.texture.name,
            mimeType: 'image/png',
            bufferView
        }) - 1;

        const sampler = writer.processSampler(
            page.texture
        );

        const textureIndex = writer.json.textures.push({
            name: page.texture.name,
            source: imageIndex,
            sampler
        }) - 1;

        console.info(
            `[Museum] Encoded grayscale lightmap ${page.index}`,
            {
                bytes: png.size,
                width: page.texture.image.width,
                height: page.texture.image.height
            }
        );

        return textureIndex;
    }

    static create(
        pages,
        instanceAttributes,
        exposure = 1.1
    ) {
        const exporter = new GLTFExporter();

        exporter.register((writer) => ({
            async afterParse() {
                if (!pages.length) return;

                const textures = [];

                for (const page of pages) {
                    const index = await MuseumExporter.writeLightmapTexture(
                        writer,
                        page
                    );

                    textures.push({
                        index,
                        texCoord: 1,
                        encoding: 'gray8-srgb'
                    });
                }

                writer.json.extensions ??= {};

                writer.json.extensions[MuseumExporter.EXTENSION] = {
                    version: 3,
                    encoding: 'gray8-srgb',
                    textures,
                    intensity: LightmapRenderer.LIGHTMAP_RANGE,
                    exposure
                };

                writer.extensionsUsed[MuseumExporter.EXTENSION] = true;
            },

            writeNode(object, definition) {
                const data = instanceAttributes.get(object);

                if (!data) return;

                const extension =
                    definition.extensions?.EXT_mesh_gpu_instancing;

                if (!extension) {
                    throw new Error(
                        `Missing GPU instancing extension: ${object.name}`
                    );
                }

                extension.attributes._LIGHTMAP_SCALE =
                    writer.processAccessor(
                        new THREE.BufferAttribute(
                            data.scales,
                            2
                        )
                    );

                extension.attributes._LIGHTMAP_OFFSET =
                    writer.processAccessor(
                        new THREE.BufferAttribute(
                            data.offsets,
                            2
                        )
                    );
            }
        }));

        return exporter;
    }
}
