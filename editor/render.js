import * as THREE from 'three';
import { BakeMaterialPolicy } from './bake-material-policy.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export class AtlasRenderer {
    constructor(editor) {
        this.editor = editor;

        this.renderer = new THREE.WebGLRenderer({
            antialias: false,
            alpha: true
        });

        this.renderer.setClearColor(0x000000, 0);
        this.renderer.shadowMap.autoUpdate = false;

        this.outputPass = new OutputPass();
    }

    syncRenderer() {
        const source = this.editor.renderer;
        const renderer = this.renderer;

        renderer.outputColorSpace = source.outputColorSpace;
        renderer.toneMapping = source.toneMapping;
        renderer.toneMappingExposure = source.toneMappingExposure;

        renderer.shadowMap.enabled = source.shadowMap.enabled;
        renderer.shadowMap.type = source.shadowMap.type;
    }

    copyLight(original, stage) {
        original.updateWorldMatrix(true, false);

        const light = original.clone(false);

        light.position.setFromMatrixPosition(original.matrixWorld);
        original.getWorldQuaternion(light.quaternion);

        if (original.target) {
            original.target.updateWorldMatrix(true, false);

            light.target = new THREE.Object3D();
            light.target.position.setFromMatrixPosition(original.target.matrixWorld);

            stage.add(light.target);
        }

        if (light.shadow) {
            light.shadow.autoUpdate = true;
            light.shadow.needsUpdate = true;
        }

        stage.add(light);

        return light;
    }

    createStage() {
        const stage = new THREE.Scene();
        const lights = [];
        const casters = [];
        const spots = [];

        const root = this.editor.root;

        root.updateMatrixWorld(true);

        stage.environment = root.environment;
        stage.environmentIntensity = root.environmentIntensity;
        stage.environmentRotation.copy(root.environmentRotation);

        for (const child of root.children) {
            if (child.isLight && child.visible) {
                lights.push(this.copyLight(child, stage));
            }
        }

        const canCastShadow = (material) => {
            if (
                !material ||
                !material.visible ||
                !BakeMaterialPolicy.usesShadows(material)
            ) {
                return false;
            }

            const name = (material.name || '')
                .trim()
                .toLowerCase();

            return (
                !material.userData?.museumGlass &&
                !/^glass(?:-border)?(?:\.|$)/.test(name) &&
                !material.transparent &&
                !(material.transmission > 0)
            );
        };

        for (const instance of this.editor.instances) {
            if (!this.editor.filters.isExportVisible(instance)) continue;

            // Collect every museum light regardless of editor selection.
            this.editor.filters.traverseMuseum(instance, (node) => {
                if (node.isSpotLight && node.userData.isMuseumSpot) {
                    spots.push({
                        light: node,
                        position: new THREE.Vector3().setFromMatrixPosition(
                            node.matrixWorld
                        )
                    });
                }
            });

            // Collect original geometry for native shadow rendering.
            this.editor.filters.traverseExport(instance, (node) => {
                if (
                    !node.isMesh ||
                    !this.editor.filters.getCastShadow(node) ||
                    node.userData.isLightPath
                ) {
                    return;
                }

                const original = this.editor.filters.getMaterial(node);

                const material = Array.isArray(original)
                    ? original.map((entry) =>
                        canCastShadow(entry) ? entry : null
                    )
                    : canCastShadow(original)
                        ? original
                        : null;

                if (
                    !material ||
                    (Array.isArray(material) && !material.some(Boolean))
                ) {
                    return;
                }

                const caster = new THREE.Mesh(
                    node.geometry,
                    material
                );

                caster.matrixAutoUpdate = false;
                caster.matrix.copy(node.matrixWorld);

                caster.castShadow = true;
                caster.customDepthMaterial = node.customDepthMaterial;
                caster.customDistanceMaterial = node.customDistanceMaterial;

                casters.push(caster);
            });
        }

        return { stage, lights, casters, spots };
    }

    bakeMaterial(source, properties) {
        const material = source.clone();

        const faceDirection = source.side === THREE.BackSide
            ? '-1.0'
            : '1.0';

        const standard = source.isMeshStandardMaterial;

        if (!standard && !source.isMeshBasicMaterial) {
            material.dispose();
            throw new Error(`Unsupported bake material: ${source.type}`);
        }

        material.side = THREE.DoubleSide;
        material.transparent = false;
        material.blending = THREE.NoBlending;

        material.depthTest = false;
        material.depthWrite = false;

        material.alphaTest = 0;
        material.alphaHash = false;
        material.alphaToCoverage = false;
        material.premultipliedAlpha = false;

        material.dithering = false;
        material.fog = false;
        material.toneMapped = false;

        // Refraction is view-dependent and cannot be stored in a surface atlas.
        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
        }

        material.customProgramCacheKey = () => {
            return `museum-uv-${properties}-${faceDirection}`;
        };

        material.onBeforeCompile = (shader) => {
            // Preserve source UVs and introduce a dedicated atlas attribute.
            shader.vertexShader =
                'attribute vec2 museumBakeUv;\n' +
                shader.vertexShader;

            // Preserve the real world and view positions used by lighting.
            // Only replace the final rasterization coordinates.
            shader.vertexShader = shader.vertexShader.replace(
                '#include <project_vertex>',
                `
                    #include <project_vertex>

                    gl_Position = vec4(
                        museumBakeUv * 2.0 - 1.0,
                        0.0,
                        1.0
                    );
                `
            );

            // UV winding must not determine the physical surface orientation.
            const normalChunk = THREE.ShaderChunk.normal_fragment_begin
                .replace(
                    /float faceDirection\s*=\s*[^;]+;/,
                    `float faceDirection = ${faceDirection};`
                )
                .replace(
                    'normalize( cross( fdx, fdy ) )',
                    `normalize( cross( fdx, fdy ) )
                        * (gl_FrontFacing ? 1.0 : -1.0)
                        * faceDirection`
                );

            // Correct derivative-based tangent frames on mirrored UV charts.
            const tangentChunk = THREE.ShaderChunk.normalmap_pars_fragment.replace(
                'return mat3( T * scale, B * scale, N );',
                `
                    float orientation =
                        dot(cross(q0, q1), N) < 0.0 ? -1.0 : 1.0;

                    return mat3(
                        T * scale * orientation,
                        B * scale * orientation,
                        N
                    );
                `
            );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <normal_fragment_begin>',
                    normalChunk
                )
                .replace(
                    '#include <normalmap_pars_fragment>',
                    tangentChunk
                );

            const channels = standard
                ? `
                    clamp(roughnessFactor, 0.0, 1.0),
                    clamp(
                        max(
                            max(
                                totalEmissiveRadiance.r,
                                totalEmissiveRadiance.g
                            ),
                            totalEmissiveRadiance.b
                        ),
                        0.0,
                        1.0
                    )
                `
                : '1.0, 0.0';

            // Alpha is reserved for atlas coverage in both passes.
            const output = properties
                ? `
                    gl_FragColor = vec4(
                        clamp(diffuseColor.a, 0.0, 1.0),
                        ${channels},
                        1.0
                    );
                `
                : `
                    gl_FragColor = vec4(outgoingLight, 1.0);
                `;

            shader.fragmentShader = shader.fragmentShader
                .replace('#include <opaque_fragment>', output)
                .replace('#include <tonemapping_fragment>', '')
                .replace('#include <colorspace_fragment>', '');
        };

        if (!properties && standard) {
            this.ambientOcclusion?.apply(material);
        }

        return material;
    }

    createTarget(width, height, type) {
        const target = new THREE.WebGLRenderTarget(width, height, {
            format: THREE.RGBAFormat,
            type,
            depthBuffer: false,
            stencilBuffer: false,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter
        });

        target.texture.colorSpace = THREE.NoColorSpace;

        return target;
    }

    read(target, width, height) {
        const pixels = new Uint8Array(width * height * 4);

        this.renderer.readRenderTargetPixels(
            target,
            0,
            0,
            width,
            height,
            pixels
        );

        return pixels;
    }

    rasterize(model, width, height) {
        const LIGHT_RADIUS = 5;
        const MAX_LIGHTS = 8;

        this.syncRenderer();

        const renderer = this.renderer;
        const camera = this.editor.camera.clone();

        camera.updateMatrixWorld(true);

        const { stage, lights, casters, spots } = this.createStage();

        const groups = new Map();
        const materials = [];
        const propertyStage = new THREE.Scene();

        const hdr = this.createTarget(
            width,
            height,
            THREE.HalfFloatType
        );

        const ldr = this.createTarget(
            width,
            height,
            THREE.UnsignedByteType
        );

        const shadowTarget = this.createTarget(
            1,
            1,
            THREE.UnsignedByteType
        );

        const previousAutoClear = renderer.autoClear;

        const removeLight = (light) => {
            stage.remove(light);

            if (light.target) {
                stage.remove(light.target);
            }

            light.shadow?.dispose();
        };

        try {
            if (!renderer.extensions.has('EXT_color_buffer_float')) {
                throw new Error(
                    'Floating-point render targets are not supported'
                );
            }

            model.updateMatrixWorld(true);

            // Group atlas meshes by asset instance.
            model.traverse((object) => {
                if (!object.isMesh) return;

                if (object.material.userData?.museumGlass) {
                    return;
                }

                const uv = object.geometry.getAttribute('uv1');

                if (!uv) {
                    throw new Error(`Missing uv1: ${object.name}`);
                }

                if (Array.isArray(object.material)) {
                    throw new Error(
                        `Unexpected material array: ${object.name}`
                    );
                }

                const instanceId = object.userData.museumInstanceId;

                if (!instanceId) {
                    throw new Error(
                        `Missing instance mapping: ${object.name}`
                    );
                }

                if (!groups.has(instanceId)) {
                    groups.set(instanceId, {
                        bounds: new THREE.Box3(),
                        meshes: []
                    });
                }

                const group = groups.get(instanceId);

                group.bounds.union(
                    new THREE.Box3().setFromObject(object)
                );

                object.geometry.setAttribute('museumBakeUv', uv);

                const shaded = this.bakeMaterial(
                    object.material,
                    false
                );

                const properties = this.bakeMaterial(
                    object.material,
                    true
                );

                materials.push(shaded, properties);

                const mesh = new THREE.Mesh(
                    object.geometry,
                    shaded
                );

                mesh.matrixAutoUpdate = false;
                mesh.matrix.copy(object.matrixWorld);

                mesh.frustumCulled = false;
                mesh.receiveShadow =
                    object.receiveShadow &&
                    BakeMaterialPolicy.usesShadows(object.material);

                group.meshes.push(mesh);

                const propertyMesh = new THREE.Mesh(
                    object.geometry,
                    properties
                );

                propertyMesh.matrixAutoUpdate = false;
                propertyMesh.matrix.copy(object.matrixWorld);
                propertyMesh.frustumCulled = false;

                propertyStage.add(propertyMesh);
            });

            // Clear the shared atlas only once.
            renderer.setRenderTarget(hdr);
            renderer.clear(true, true, true);
            renderer.autoClear = false;

            let processed = 0;

            // Bake each asset independently into the shared atlas.
            for (const group of groups.values()) {
                const nearby = spots
                    .map((entry) => ({
                        light: entry.light,
                        distance: group.bounds.distanceToPoint(
                            entry.position
                        )
                    }))
                    .filter((entry) => {
                        const range = entry.light.distance > 0
                            ? entry.light.distance
                            : Infinity;

                        return entry.distance <= Math.min(
                            LIGHT_RADIUS,
                            range
                        );
                    })
                    .sort((a, b) => a.distance - b.distance);

                if (nearby.length > MAX_LIGHTS) {
                    console.warn(
                        `[Museum] ${nearby.length} nearby lights, limited to ${MAX_LIGHTS}`
                    );
                }

                const selected = nearby.slice(0, MAX_LIGHTS);
                const localLights = [];

                try {
                    for (const entry of selected) {
                        const light = this.copyLight(
                            entry.light,
                            stage
                        );

                        // Ignore the visibility state used by the editor.
                        light.visible = true;

                        localLights.push(light);
                    }

                    const hasShadows =
                        renderer.shadowMap.enabled &&
                        [...lights, ...localLights].some(
                            (light) => light.castShadow
                        );

                    if (hasShadows) {
                        // All opaque geometry can cast shadows.
                        for (const caster of casters) {
                            stage.add(caster);
                        }

                        // Generate shadow maps without touching the atlas.
                        renderer.setRenderTarget(shadowTarget);
                        renderer.clear(true, true, true);

                        renderer.shadowMap.needsUpdate = true;

                        renderer.render(stage, camera);

                        renderer.shadowMap.needsUpdate = false;

                        for (const caster of casters) {
                            stage.remove(caster);
                        }
                    }

                    // Render only the current asset into its UV islands.
                    for (const mesh of group.meshes) {
                        stage.add(mesh);
                    }

                    renderer.setRenderTarget(hdr);
                    renderer.render(stage, camera);

                    processed++;

                    console.info(
                        `[Museum] Baked ${processed}/${groups.size} assets with ${localLights.length} local lights`
                    );
                } finally {
                    for (const mesh of group.meshes) {
                        stage.remove(mesh);
                    }

                    for (const caster of casters) {
                        stage.remove(caster);
                    }

                    for (const light of localLights) {
                        removeLight(light);
                    }

                    renderer.shadowMap.needsUpdate = false;
                }
            }

            // Apply tone mapping to the complete lighting atlas.
            this.outputPass.render(renderer, ldr, hdr);

            const diffuse = this.read(
                ldr,
                width,
                height
            );

            // Material properties do not require lighting.
            renderer.setRenderTarget(ldr);
            renderer.clear(true, true, true);

            renderer.render(propertyStage, camera);

            const properties = this.read(
                ldr,
                width,
                height
            );

            return { diffuse, properties };
        } finally {
            renderer.autoClear = previousAutoClear;
            renderer.setRenderTarget(null);
            renderer.shadowMap.needsUpdate = false;

            hdr.dispose();
            ldr.dispose();
            shadowTarget.dispose();

            for (const material of materials) {
                material.dispose();
            }

            for (const light of lights) {
                removeLight(light);
            }
        }
    }

    pad(pixels, width, height, padding) {
        const count = width * height;
        const distance = new Int16Array(count).fill(-1);
        const source = new Int32Array(count);
        const queue = new Int32Array(count);

        let head = 0;
        let tail = 0;

        for (let i = 0; i < count; i++) {
            if (pixels[i * 4 + 3] > 0) {
                distance[i] = 0;
                source[i] = i;
                queue[tail++] = i;
            }
        }

        const output = pixels.slice();

        while (head < tail) {
            const current = queue[head++];
            const distanceFromIsland = distance[current];

            if (distanceFromIsland >= padding) continue;

            const x = current % width;
            const y = Math.floor(current / width);
            const neighbors = [];

            if (x > 0) neighbors.push(current - 1);
            if (x + 1 < width) neighbors.push(current + 1);
            if (y > 0) neighbors.push(current - width);
            if (y + 1 < height) neighbors.push(current + width);

            for (const neighbor of neighbors) {
                if (distance[neighbor] !== -1) continue;

                distance[neighbor] = distanceFromIsland + 1;
                source[neighbor] = source[current];

                output.set(
                    pixels.subarray(
                        source[current] * 4,
                        source[current] * 4 + 4
                    ),
                    neighbor * 4
                );

                queue[tail++] = neighbor;
            }
        }

        return output;
    }

    async generate(model, width, height, padding) {
        const { AmbientOcclusionBaker } = await import('./ao.js');

        this.ambientOcclusion = AmbientOcclusionBaker.build(
            this.editor,
            this.renderer
        );

        let raw;

        try {
            raw = this.rasterize(model, width, height);
        } finally {
            this.ambientOcclusion?.dispose();
            this.ambientOcclusion = null;
        }

        const diffuse = this.pad(
            raw.diffuse,
            width,
            height,
            padding
        );

        const properties = this.pad(
            raw.properties,
            width,
            height,
            padding
        );

        // Preserve the existing PNG layout while embedding opacity in the GLB.
        const rgba = diffuse.slice();

        for (let i = 0; i < rgba.length; i += 4) {
            rgba[i + 3] = properties[i];
        }

        const [diffusePNG, materialPNG] = await Promise.all([
            this.encodePNG(width, height, diffuse, false),
            this.encodePNG(width, height, properties, true)
        ]);

        const texture = new THREE.DataTexture(
            rgba,
            width,
            height
        );

        texture.name = 'MuseumBakedDiffuse';
        texture.channel = 1;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;

        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearMipmapLinearFilter;

        texture.generateMipmaps = true;
        texture.needsUpdate = true;

        return {
            images: { diffusePNG, materialPNG },
            texture
        };
    }

    crc32(bytes) {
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

    chunk(name, payload) {
        const bytes = new Uint8Array(payload.length + 12);
        const view = new DataView(bytes.buffer);

        view.setUint32(0, payload.length, false);

        for (let i = 0; i < 4; i++) {
            bytes[4 + i] = name.charCodeAt(i);
        }

        bytes.set(payload, 8);

        view.setUint32(
            bytes.length - 4,
            this.crc32(bytes.subarray(4, bytes.length - 4)),
            false
        );

        return bytes;
    }

    async encodePNG(width, height, pixels, linear) {
        const rows = new Uint8Array(
            height * (1 + width * 4)
        );

        for (let y = 0; y < height; y++) {
            rows.set(
                pixels.subarray(
                    y * width * 4,
                    (y + 1) * width * 4
                ),
                y * (width * 4 + 1) + 1
            );
        }

        const compressed = new Uint8Array(
            await new Response(
                new Blob([rows]).stream().pipeThrough(
                    new CompressionStream('deflate')
                )
            ).arrayBuffer()
        );

        const header = new Uint8Array(13);
        const view = new DataView(header.buffer);

        view.setUint32(0, width, false);
        view.setUint32(4, height, false);

        header[8] = 8;
        header[9] = 6;

        const signature = new Uint8Array([
            137, 80, 78, 71, 13, 10, 26, 10
        ]);

        const colorProfile = linear
            ? this.chunk(
                'gAMA',
                new Uint8Array([0x00, 0x01, 0x86, 0xa0])
            )
            : this.chunk(
                'sRGB',
                new Uint8Array([0])
            );

        return new Blob([
            signature,
            this.chunk('IHDR', header),
            colorProfile,
            this.chunk('IDAT', compressed),
            this.chunk('IEND', new Uint8Array())
        ], {
            type: 'image/png'
        });
    }

    dispose() {
        this.outputPass.dispose();
        this.renderer.dispose();
    }
}
