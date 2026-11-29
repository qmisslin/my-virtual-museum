import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { AtlasRenderer } from './render.js';
import { AmbientOcclusionBaker } from './ao.js';

export const LIGHTMAP_EXTENSION = 'EXT_museum_lightmap';

export class LightmapAllocator {
    constructor(size, padding) {
        this.size = size;
        this.padding = padding;
        this.pages = [];
    }

    createPage() {
        const page = {
            index: this.pages.length,
            placements: [],
            free: [{
                x: 0,
                y: 0,
                width: this.size,
                height: this.size
            }],
            texture: null
        };

        this.pages.push(page);

        return page;
    }

    intersects(a, b) {
        return (
            a.x < b.x + b.width &&
            a.x + a.width > b.x &&
            a.y < b.y + b.height &&
            a.y + a.height > b.y
        );
    }

    contains(a, b) {
        return (
            a.x <= b.x &&
            a.y <= b.y &&
            a.x + a.width >= b.x + b.width &&
            a.y + a.height >= b.y + b.height
        );
    }

    splitFreeRectangles(page, used) {
        const next = [];

        for (const rect of page.free) {
            if (!this.intersects(rect, used)) {
                next.push(rect);
                continue;
            }

            if (used.x > rect.x) {
                next.push({
                    x: rect.x,
                    y: rect.y,
                    width: used.x - rect.x,
                    height: rect.height
                });
            }

            if (used.x + used.width < rect.x + rect.width) {
                next.push({
                    x: used.x + used.width,
                    y: rect.y,
                    width: rect.x + rect.width - used.x - used.width,
                    height: rect.height
                });
            }

            if (used.y > rect.y) {
                next.push({
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: used.y - rect.y
                });
            }

            if (used.y + used.height < rect.y + rect.height) {
                next.push({
                    x: rect.x,
                    y: used.y + used.height,
                    width: rect.width,
                    height: rect.y + rect.height - used.y - used.height
                });
            }
        }

        page.free = next.filter((rect, i) => {
            if (rect.width <= 0 || rect.height <= 0) {
                return false;
            }

            return !next.some((other, j) => {
                if (i === j) return false;
                if (!this.contains(other, rect)) return false;

                return !this.contains(rect, other) || j < i;
            });
        });
    }

    findPosition(page, size) {
        let best = null;

        for (const rect of page.free) {
            if (rect.width < size || rect.height < size) {
                continue;
            }

            const remainingWidth = rect.width - size;
            const remainingHeight = rect.height - size;

            const shortSide = Math.min(
                remainingWidth,
                remainingHeight
            );

            const longSide = Math.max(
                remainingWidth,
                remainingHeight
            );

            if (
                !best ||
                shortSide < best.shortSide ||
                (
                    shortSide === best.shortSide &&
                    longSide < best.longSide
                )
            ) {
                best = {
                    x: rect.x,
                    y: rect.y,
                    width: size,
                    height: size,
                    shortSide,
                    longSide
                };
            }
        }

        return best;
    }

    allocate(entry) {
        const size = entry.size;
        const reservedSize = size + this.padding * 2;

        if (reservedSize > this.size) {
            throw new Error(
                `Module ${entry.module.id} exceeds lightmap page size`
            );
        }

        let page = null;
        let position = null;

        for (const candidate of this.pages) {
            const available = this.findPosition(
                candidate,
                reservedSize
            );

            if (available) {
                page = candidate;
                position = available;
                break;
            }
        }

        if (!page) {
            page = this.createPage();
            position = this.findPosition(page, reservedSize);
        }

        if (!position) {
            throw new Error('Unable to allocate lightmap region');
        }

        this.splitFreeRectangles(page, position);

        const placement = {
            ...entry,
            page: page.index,

            x: position.x + this.padding,
            y: position.y + this.padding,

            scale: [
                size / this.size,
                size / this.size
            ],

            offset: [
                (position.x + this.padding) / this.size,
                (position.y + this.padding) / this.size
            ]
        };

        page.placements.push(placement);

        return placement;
    }

    pack(entries) {
        const sorted = [...entries].sort(
            (a, b) => b.size - a.size
        );

        const placements = new Map();

        for (const entry of sorted) {
            placements.set(
                entry.instance,
                this.allocate(entry)
            );
        }

        return {
            pages: this.pages,
            placements
        };
    }
}

export class LightmapRenderer extends AtlasRenderer {
    static LIGHTMAP_RANGE = 8;
    static LIGHT_RADIUS = 5;
    static MAX_LIGHTS = 8;

    syncRenderer() {
        super.syncRenderer();

        this.renderer.toneMapping = THREE.NoToneMapping;
        this.renderer.toneMappingExposure = 1;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    }

    createLightmapMaterial(source, placement) {
        const neutral = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            metalness: 0,
            roughness: 1,
            side: source.side,
            flatShading: source.flatShading
        });

        const material = super.bakeMaterial(
            neutral,
            false
        );

        neutral.dispose();

        const previousCompile = material.onBeforeCompile;

        const previousCacheKey =
            material.customProgramCacheKey.bind(material);

        const range =
            LightmapRenderer.LIGHTMAP_RANGE.toFixed(6);

        const transform = new THREE.Vector4(
            placement.scale[0],
            placement.scale[1],
            placement.offset[0],
            placement.offset[1]
        );

        material.customProgramCacheKey = () =>
            `${previousCacheKey()}-museum-paged-${range}`;

        material.onBeforeCompile = function (shader, renderer) {
            previousCompile.call(this, shader, renderer);

            shader.uniforms.uMuseumBakeTransform = {
                value: transform
            };

            shader.vertexShader = `
                uniform vec4 uMuseumBakeTransform;
            ` + shader.vertexShader;

            shader.vertexShader = shader.vertexShader.replace(
                'museumBakeUv * 2.0 - 1.0',
                `
                    (
                        museumBakeUv * uMuseumBakeTransform.xy +
                        uMuseumBakeTransform.zw
                    ) * 2.0 - 1.0
                `
            );

            shader.fragmentShader = shader.fragmentShader.replace(
                'gl_FragColor = vec4(outgoingLight, 1.0);',
                `
                    vec3 museumLighting =
                        reflectedLight.directDiffuse +
                        reflectedLight.indirectDiffuse;

                    float intensity = dot(
                    museumLighting,
                    vec3(0.2126, 0.7152, 0.0722)
                );

                float value = clamp(
                    intensity / ${range},
                    0.0,
                    1.0
                );

                float encoded = mix(
                    value * 12.92,
                    1.055 * pow(
                        value,
                        1.0 / 2.4
                    ) - 0.055,
                    step(0.0031308, value)
                );

                gl_FragColor = vec4(
                    encoded,
                    encoded,
                    encoded,
                    1.0
                );
                `
            );
        };

        material.needsUpdate = true;

        return material;
    }

    selectLights(spots, bounds) {
        return spots
            .map((entry) => ({
                light: entry.light,
                distance: bounds.distanceToPoint(
                    entry.position
                )
            }))
            .filter((entry) => {
                const range = entry.light.distance > 0
                    ? entry.light.distance
                    : Infinity;

                return entry.distance <= Math.min(
                    range,
                    LightmapRenderer.LIGHT_RADIUS
                );
            })
            .sort((a, b) => a.distance - b.distance)
            .slice(0, LightmapRenderer.MAX_LIGHTS);
    }

    removeLight(light, stage) {
        stage.remove(light);

        if (light.target) {
            stage.remove(light.target);
        }

        light.shadow?.dispose();
    }

    rasterizePlacement(
        placement,
        context,
        target,
        shadowTarget,
        camera
    ) {
        const renderer = this.renderer;

        const {
            stage,
            lights,
            casters,
            spots
        } = context;

        const meshes = [];
        const materials = [];
        const localLights = [];
        const bounds = new THREE.Box3();

        try {
            for (const part of placement.module.parts) {
                if (!part.lightmapped) continue;

                const geometry = part.geometry;

                geometry.setAttribute(
                    'museumBakeUv',
                    geometry.getAttribute('uv1')
                );

                const material = this.createLightmapMaterial(
                    part.material,
                    placement
                );

                const mesh = new THREE.Mesh(
                    geometry,
                    material
                );

                mesh.matrixAutoUpdate = false;
                mesh.matrix.copy(placement.matrix);

                mesh.updateMatrixWorld(true);

                mesh.frustumCulled = false;
                mesh.receiveShadow = part.receiveShadow;

                bounds.union(
                    new THREE.Box3().setFromObject(mesh)
                );

                meshes.push(mesh);
                materials.push(material);
            }

            if (!meshes.length || bounds.isEmpty()) {
                return;
            }

            const selected = this.selectLights(
                spots,
                bounds
            );

            for (const entry of selected) {
                const light = this.copyLight(
                    entry.light,
                    stage
                );

                light.visible = true;

                localLights.push(light);
            }

            const hasShadows =
                renderer.shadowMap.enabled &&
                [...lights, ...localLights].some(
                    (light) => light.castShadow
                );

            if (hasShadows) {
                for (const caster of casters) {
                    stage.add(caster);
                }

                renderer.setRenderTarget(shadowTarget);
                renderer.clear(true, true, true);

                renderer.shadowMap.needsUpdate = true;

                renderer.render(stage, camera);

                renderer.shadowMap.needsUpdate = false;

                for (const caster of casters) {
                    stage.remove(caster);
                }
            }

            for (const mesh of meshes) {
                stage.add(mesh);
            }

            renderer.setRenderTarget(target);
            renderer.render(stage, camera);
        } finally {
            for (const mesh of meshes) {
                stage.remove(mesh);

                mesh.geometry.deleteAttribute(
                    'museumBakeUv'
                );
            }

            for (const caster of casters) {
                stage.remove(caster);
            }

            for (const light of localLights) {
                this.removeLight(light, stage);
            }

            for (const material of materials) {
                material.dispose();
            }

            renderer.shadowMap.needsUpdate = false;
        }
    }

    createLightmapTexture(pixels, size, index) {
        const texture = new THREE.DataTexture(
            pixels,
            size,
            size,
            THREE.RGBAFormat,
            THREE.UnsignedByteType
        );

        texture.name =
            `MuseumLightmap_${String(index).padStart(3, '0')}`;

        texture.channel = 1;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;

        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;

        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;

        texture.generateMipmaps = false;
        texture.needsUpdate = true;

        return texture;
    }

    async generatePages(pages, size, padding, report) {
        if (!pages.length) return;

        this.syncRenderer();

        const renderer = this.renderer;

        const camera = this.editor.camera.clone();

        camera.updateMatrixWorld(true);

        const context = this.createStage();

        const target = this.createTarget(
            size,
            size,
            THREE.UnsignedByteType
        );

        const shadowTarget = this.createTarget(
            1,
            1,
            THREE.UnsignedByteType
        );

        const previousAutoClear = renderer.autoClear;

        try {
            this.ambientOcclusion =
                AmbientOcclusionBaker.build(
                    this.editor,
                    renderer
                );

            renderer.autoClear = false;

            for (const page of pages) {
                report?.(
                    `Baking lightmap ${page.index + 1}/${pages.length}...`
                );

                renderer.setRenderTarget(target);
                renderer.clear(true, true, true);

                for (const placement of page.placements) {
                    this.rasterizePlacement(
                        placement,
                        context,
                        target,
                        shadowTarget,
                        camera
                    );
                }

                const raw = this.read(
                    target,
                    size,
                    size
                );

                const pixels = this.pad(
                    raw,
                    size,
                    size,
                    padding
                );

                // Alpha is only used for coverage during baking.
                for (let i = 3; i < pixels.length; i += 4) {
                    pixels[i] = 255;
                }

                page.texture = this.createLightmapTexture(
                    pixels,
                    size,
                    page.index
                );

                console.info(
                    `[Museum] Lightmap ${page.index + 1}/${pages.length}: ` +
                    `${page.placements.length} instances baked`
                );

                // Allow the editor to refresh between pages.
                await new Promise(requestAnimationFrame);
            }
        } finally {
            renderer.autoClear = previousAutoClear;
            renderer.setRenderTarget(null);
            renderer.shadowMap.needsUpdate = false;

            target.dispose();
            shadowTarget.dispose();

            for (const light of context.lights) {
                this.removeLight(light, context.stage);
            }

            this.ambientOcclusion?.dispose();
            this.ambientOcclusion = null;
        }
    }

    async encodeLightmap(page) {
        return encodeGrayscalePNG(page.texture);
    }
}

function crc32(bytes) {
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

function createPNGChunk(name, payload) {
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

        crc32(
            bytes.subarray(4, bytes.length - 4)
        ),

        false
    );

    return bytes;
}

function paethPredictor(a, b, c) {
    const p = a + b - c;

    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);

    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;

    return c;
}

export async function encodeGrayscalePNG(texture) {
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
                paethPredictor(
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

        createPNGChunk(
            'IHDR',
            header
        ),

        createPNGChunk(
            'sRGB',
            new Uint8Array([0])
        ),

        createPNGChunk(
            'IDAT',
            compressed
        ),

        createPNGChunk(
            'IEND',
            new Uint8Array()
        )
    ], {
        type: 'image/png'
    });
}

async function writeLightmapTexture(writer, page) {
    const png = await encodeGrayscalePNG(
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

export function createMuseumExporter(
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
                const index = await writeLightmapTexture(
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

            writer.json.extensions[LIGHTMAP_EXTENSION] = {
                version: 3,
                encoding: 'gray8-srgb',
                textures,
                intensity: LightmapRenderer.LIGHTMAP_RANGE,
                exposure
            };

            writer.extensionsUsed[LIGHTMAP_EXTENSION] = true;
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