import * as THREE from 'three';
import { AtlasRenderer } from './render.js';
import { AmbientOcclusionBaker } from './ao.js';
import { BakeMaterialPolicy } from './bake-material-policy.js';
import { LightmapCoverage } from './lightmap-coverage.js';
import { GrayscalePNG } from './grayscale-png.js';

export class LightmapRenderer extends AtlasRenderer {
    static LIGHTMAP_RANGE = 8;
    static LIGHT_RADIUS = 5;
    static MAX_LIGHTS = 8;

    static SUPERSAMPLING_FACTORS = [1, 2, 4];

    syncRenderer() {
        super.syncRenderer();

        this.renderer.toneMapping = THREE.NoToneMapping;
        this.renderer.toneMappingExposure = 1;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    }

    createLightmapMaterial(source, placement) {
        const neutral = new THREE.MeshStandardMaterial({
            name: source.name,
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
                mesh.receiveShadow =
                    part.receiveShadow &&
                    BakeMaterialPolicy.usesShadows(part.material);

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

    getSupersamplingFactors(size) {
        const maximum =
            this.renderer.capabilities.maxTextureSize;

        return LightmapRenderer.SUPERSAMPLING_FACTORS
            .filter(factor => size * factor <= maximum);
    }

    rasterizePage(
        page,
        context,
        size,
        shadowTarget,
        camera,
        factor
    ) {
        const resolution = size * factor;

        const target = this.createTarget(
            resolution,
            resolution,
            THREE.UnsignedByteType
        );

        try {
            this.renderer.setRenderTarget(target);

            this.renderer.clear(true, true, true);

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
                resolution,
                resolution
            );

            return LightmapCoverage.resolve(
                raw,
                size,
                factor
            );
        } finally {
            this.renderer.setRenderTarget(null);

            target.dispose();
        }
    }

    bakePage(
        page,
        context,
        size,
        padding,
        shadowTarget,
        camera,
        report
    ) {
        const factors = this.getSupersamplingFactors(size);

        if (!factors.length) {
            throw new Error(
                'Lightmap resolution exceeds GPU capabilities'
            );
        }

        let best = null;

        for (const factor of factors) {
            report?.(
                'Baking lightmap ' +
                (page.index + 1) +
                ' (' + factor + 'x supersampling)...'
            );

            const raw = this.rasterizePage(
                page,
                context,
                size,
                shadowTarget,
                camera,
                factor
            );

            // Preserve coverage until padding and validation
            // have completed.

            const pixels = this.pad(
                raw,
                size,
                size,
                padding
            );

            const coverage = LightmapCoverage.inspect(
                page,
                pixels,
                size
            );

            LightmapCoverage.report(
                page,
                factor,
                coverage
            );

            const score =
                coverage.uncoveredSamples +
                coverage.darkSamples;

            if (
                !best ||
                score <= best.score
            ) {
                best = {
                    pixels,
                    coverage,
                    factor,
                    score
                };
            }

            if (!coverage.needsRetry) {
                break;
            }

            console.warn(
                '[Museum] Lightmap requires additional sampling',
                {
                    page: page.index + 1,
                    supersampling: factor,
                    uncoveredSamples:
                        coverage.uncoveredSamples,

                    darkSamples:
                        coverage.darkSamples
                }
            );
        }

        if (
            best.coverage.needsRetry ||
            best.coverage.degenerateTriangles > 0 ||
            best.coverage.invalidTriangles > 0
        ) {
            console.warn(
                '[Museum] Residual lightmap coverage issues',
                {
                    page: page.index + 1,
                    supersampling: best.factor,

                    uncoveredSamples:
                        best.coverage.uncoveredSamples,

                    darkSamples:
                        best.coverage.darkSamples,

                    degenerateTriangles:
                        best.coverage.degenerateTriangles,

                    invalidTriangles:
                        best.coverage.invalidTriangles
                }
            );
        }

        return best.pixels;
    }

    async generatePages(pages, size, padding, report) {
        if (!pages.length) return;

        this.syncRenderer();

        const renderer = this.renderer;

        const camera = this.editor.camera.clone();

        camera.updateMatrixWorld(true);

        const context = this.createStage();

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

                const pixels = this.bakePage(
                    page,
                    context,
                    size,
                    padding,
                    shadowTarget,
                    camera,
                    report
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

            shadowTarget.dispose();

            for (const light of context.lights) {
                this.removeLight(light, context.stage);
            }

            this.ambientOcclusion?.dispose();
            this.ambientOcclusion = null;
        }
    }

    async encodeLightmap(page) {
        return GrayscalePNG.encode(page.texture);
    }
}
