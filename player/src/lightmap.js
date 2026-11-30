import * as THREE from 'three';

export class MuseumLightmaps {
    static EXTENSION = 'EXT_museum_lightmap';

    static ENABLED = true;
    static INTENSITY = 1;
    static EMISSIVE_INTENSITY = 1;

    static async loadTexture(parser, definition) {
        const texture = await parser.getDependency(
            'texture',
            definition.index
        );

        texture.channel = definition.texCoord ?? 1;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;

        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;

        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;

        texture.generateMipmaps = false;

        texture.userData.museumMonochrome =
            definition.encoding === 'gray8-srgb';

        texture.needsUpdate = true;

        return texture;
    }

    static LIGHT_COLOR = 0xffefca; // #ffefca

    static configureMaterial(
        source,
        texture,
        intensity,
        transform,
        instanced
    ) {
        const material = new THREE.MeshBasicMaterial({
            name: source.name,

            color: source.color.clone(),
            map: source.map,

            lightMap: texture,
            lightMapIntensity: intensity * this.INTENSITY,

            opacity: source.opacity,
            alphaMap: source.alphaMap,
            alphaTest: source.alphaTest,
            alphaHash: source.alphaHash,
            alphaToCoverage: source.alphaToCoverage,

            transparent: source.transparent,
            blending: source.blending,
            premultipliedAlpha: source.premultipliedAlpha,

            side: source.side,
            forceSinglePass: source.forceSinglePass,

            depthTest: source.depthTest,
            depthWrite: source.depthWrite,
            depthFunc: source.depthFunc,
            colorWrite: source.colorWrite,

            vertexColors: source.vertexColors,

            polygonOffset: source.polygonOffset,
            polygonOffsetFactor: source.polygonOffsetFactor,
            polygonOffsetUnits: source.polygonOffsetUnits,

            fog: source.fog,
            dithering: source.dithering,
            toneMapped: true
        });

        material.userData = {
            ...source.userData,
            museumLightmapped: true
        };

        // Preserve emissive metadata for glow generation.
        if (source.emissive) {
            const color = source.emissive.getHex();

            if (
                color !== 0 &&
                !material.userData.museumGlowColor
            ) {
                material.userData.museumGlowColor = color;
            }
        }

        const enabled = this.ENABLED;

        const monochrome =
            texture.userData.museumMonochrome === true;

        const lightColor = new THREE.Color(
            this.LIGHT_COLOR
        );

        const emissive = source.emissive
            ? source.emissive.clone()
            : new THREE.Color(0x000000);

        emissive.multiplyScalar(
            (source.emissiveIntensity ?? 1) *
            this.EMISSIVE_INTENSITY
        );

        const hasEmission = (
            emissive.r !== 0 ||
            emissive.g !== 0 ||
            emissive.b !== 0
        );

        const emissiveMap = hasEmission
            ? source.emissiveMap
            : null;

        const hasEmissiveMap = Boolean(emissiveMap);

        if (hasEmissiveMap && emissiveMap.channel !== 0) {
            throw new Error(
                `Unsupported emissive UV channel: ${source.name}`
            );
        }

        // Keep the custom texture accessible to resource disposal.
        material.museumEmissiveMap = emissiveMap;

        if (hasEmissiveMap && emissiveMap.matrixAutoUpdate) {
            emissiveMap.updateMatrix();
        }

        material.customProgramCacheKey = () => [
            'museum-unlit-v1',
            instanced,
            enabled,
            monochrome,
            hasEmission,
            hasEmissiveMap
        ].join('-');

        material.onBeforeCompile = (shader) => {
            let vertexHeader = '';
            let fragmentHeader = '';
            let uvCode = '';

            if (enabled) {
                if (instanced) {
                    vertexHeader += `
                    attribute vec2 _LIGHTMAP_SCALE;
                    attribute vec2 _LIGHTMAP_OFFSET;
                `;

                    uvCode += `
                    #ifdef USE_LIGHTMAP

                        vLightMapUv =
                            vLightMapUv *
                            _LIGHTMAP_SCALE +
                            _LIGHTMAP_OFFSET;

                    #endif
                `;
                } else {
                    shader.uniforms.uMuseumLightmapTransform = {
                        value: transform ?? new THREE.Vector4(
                            1,
                            1,
                            0,
                            0
                        )
                    };

                    vertexHeader += `
                    uniform vec4 uMuseumLightmapTransform;
                `;

                    uvCode += `
                    #ifdef USE_LIGHTMAP

                        vLightMapUv =
                            vLightMapUv *
                            uMuseumLightmapTransform.xy +
                            uMuseumLightmapTransform.zw;

                    #endif
                `;
                }
            }

            let lighting = 'vec3(1.0)';

            if (enabled) {
                if (monochrome) {
                    shader.uniforms.uMuseumLightColor = {
                        value: lightColor
                    };

                    fragmentHeader += `
                    uniform vec3 uMuseumLightColor;
                `;

                    lighting = `
                    uMuseumLightColor *
                    texture2D(
                        lightMap,
                        vLightMapUv
                    ).r *
                    lightMapIntensity
                `;
                } else {
                    lighting = `
                    texture2D(
                        lightMap,
                        vLightMapUv
                    ).rgb *
                    lightMapIntensity
                `;
                }
            }

            let emission = 'vec3(0.0)';

            if (hasEmission) {
                shader.uniforms.uMuseumEmissive = {
                    value: emissive
                };

                fragmentHeader += `
                uniform vec3 uMuseumEmissive;
            `;

                emission = 'uMuseumEmissive';

                if (hasEmissiveMap) {
                    shader.uniforms.uMuseumEmissiveMap = {
                        value: emissiveMap
                    };

                    shader.uniforms.uMuseumEmissiveTransform = {
                        value: emissiveMap.matrix
                    };

                    vertexHeader += `
                    uniform mat3 uMuseumEmissiveTransform;

                    varying vec2 vMuseumEmissiveUv;
                `;

                    fragmentHeader += `
                    uniform sampler2D uMuseumEmissiveMap;

                    varying vec2 vMuseumEmissiveUv;
                `;

                    uvCode += `
                    vMuseumEmissiveUv = (
                        uMuseumEmissiveTransform *
                        vec3(uv, 1.0)
                    ).xy;
                `;

                    emission = `
                    uMuseumEmissive *
                    texture2D(
                        uMuseumEmissiveMap,
                        vMuseumEmissiveUv
                    ).rgb
                `;
                }
            }

            shader.vertexShader =
                vertexHeader + shader.vertexShader;

            shader.fragmentShader =
                fragmentHeader + shader.fragmentShader;

            shader.vertexShader = shader.vertexShader.replace(
                '#include <uv_vertex>',
                `
                #include <uv_vertex>

                ${uvCode}
            `
            );

            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <opaque_fragment>',
                `
                vec3 museumLighting = ${lighting};
                vec3 museumEmission = ${emission};

                outgoingLight =
                    diffuseColor.rgb *
                    museumLighting +
                    museumEmission;

                #include <opaque_fragment>
            `
            );
        };

        material.needsUpdate = true;

        return material;
    }

    static validateInstanceAttributes(mesh) {
        const scale = mesh.geometry.getAttribute(
            '_LIGHTMAP_SCALE'
        );

        const offset = mesh.geometry.getAttribute(
            '_LIGHTMAP_OFFSET'
        );

        if (
            !scale?.isInstancedBufferAttribute ||
            !offset?.isInstancedBufferAttribute
        ) {
            throw new Error(
                `Missing instanced lightmap attributes: ${mesh.name}`
            );
        }

        if (
            scale.count !== mesh.count ||
            offset.count !== mesh.count
        ) {
            throw new Error(
                `Invalid lightmap instance count: ${mesh.name}`
            );
        }
    }

    static async applyPaged(gltf, renderer, extension) {
        const textures = [];

        for (const definition of extension.textures) {
            textures.push(
                await this.loadTexture(
                    gltf.parser,
                    definition
                )
            );
        }

        const cache = new Map();
        const replaced = new Set();

        let instancedMeshes = 0;
        let regularMeshes = 0;

        gltf.scene.traverse((mesh) => {
            if (!mesh.isMesh) return;

            const page = mesh.userData.museumLightmapPage;

            if (!Number.isInteger(page)) {
                return;
            }

            const texture = textures[page];

            if (!texture) {
                throw new Error(
                    `Unknown lightmap page ${page}: ${mesh.name}`
                );
            }

            if (!mesh.geometry.hasAttribute('uv1')) {
                throw new Error(
                    `Missing lightmap UV1: ${mesh.name}`
                );
            }

            const instanced = Boolean(
                mesh.isInstancedMesh
            );

            let transform = null;

            if (instanced) {
                this.validateInstanceAttributes(mesh);

                instancedMeshes += mesh.count;
            } else {
                const scale =
                    mesh.userData.lightmapScale;

                const offset =
                    mesh.userData.lightmapOffset;

                if (
                    !Array.isArray(scale) ||
                    !Array.isArray(offset)
                ) {
                    throw new Error(
                        `Missing lightmap transform: ${mesh.name}`
                    );
                }

                transform = new THREE.Vector4(
                    scale[0],
                    scale[1],
                    offset[0],
                    offset[1]
                );

                regularMeshes++;
            }

            const replaceMaterial = (source) => {
                if (!source.isMeshStandardMaterial) {
                    return source;
                }

                const key = [
                    source.uuid,
                    page,
                    instanced,

                    transform
                        ? transform.toArray().join(',')
                        : ''
                ].join(':');

                if (!cache.has(key)) {
                    cache.set(
                        key,
                        this.configureMaterial(
                            source,
                            texture,
                            extension.intensity ?? 1,
                            transform,
                            instanced
                        )
                    );
                }

                replaced.add(source);

                return cache.get(key);
            };

            mesh.material = Array.isArray(mesh.material)
                ? mesh.material.map(replaceMaterial)
                : replaceMaterial(mesh.material);
        });

        const used = new Set();

        gltf.scene.traverse((mesh) => {
            if (!mesh.isMesh) return;

            for (const material of [].concat(mesh.material)) {
                used.add(material);
            }
        });

        for (const material of replaced) {
            if (!used.has(material)) {
                material.dispose();
            }
        }

        renderer.toneMapping = THREE.ACESFilmicToneMapping;

        renderer.toneMappingExposure =
            extension.exposure ?? 1.1;

        console.info('[Museum] Lightmaps loaded', {
            pages: textures.length,
            instancedMeshes,
            regularMeshes,
            runtimeMaterials: cache.size
        });

        return textures.length;
    }

    static async applyLegacy(gltf, renderer) {
        const textures = new Map();
        const materials = new Map();
        const meshes = [];

        let exposure = 1.1;

        gltf.scene.traverse((mesh) => {
            if (mesh.isMesh) {
                meshes.push(mesh);
            }
        });

        for (const mesh of meshes) {
            const sources = [].concat(mesh.material);
            const replacements = [];

            for (const source of sources) {
                if (materials.has(source)) {
                    replacements.push(
                        materials.get(source)
                    );

                    continue;
                }

                const extension =
                    source.userData?.gltfExtensions?.[
                    this.EXTENSION
                    ];

                if (
                    !extension?.lightMap ||
                    !source.isMeshStandardMaterial
                ) {
                    replacements.push(source);
                    continue;
                }

                const index = extension.lightMap.index;

                if (!textures.has(index)) {
                    textures.set(
                        index,
                        await this.loadTexture(
                            gltf.parser,
                            extension.lightMap
                        )
                    );
                }

                const material = this.configureMaterial(
                    source,
                    textures.get(index),
                    extension.intensity ?? 1,

                    new THREE.Vector4(
                        1,
                        1,
                        0,
                        0
                    ),

                    false
                );

                materials.set(source, material);

                replacements.push(material);

                exposure =
                    extension.exposure ?? exposure;
            }

            mesh.material = Array.isArray(mesh.material)
                ? replacements
                : replacements[0];
        }

        for (const source of materials.keys()) {
            source.dispose();
        }

        renderer.toneMapping = textures.size
            ? THREE.ACESFilmicToneMapping
            : THREE.NoToneMapping;

        renderer.toneMappingExposure = exposure;

        return textures.size;
    }

    static async apply(gltf, renderer) {
        const extension =
            gltf.parser.json.extensions?.[
            this.EXTENSION
            ];

        if (
            extension?.version === 3 &&
            Array.isArray(extension.textures)
        ) {
            return this.applyPaged(
                gltf,
                renderer,
                extension
            );
        }

        return this.applyLegacy(
            gltf,
            renderer
        );
    }
}