import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { MuseumLightmaps } from './lightmap.js';
import { MuseumContent } from './content.js';
import { MuseumInfo } from './info.js';
import { MuseumLocalFiles } from './local-files.js';

export class MuseumLoader {
    static ENVIRONMENT_URL = new URL('../assets/environment.hdr', import.meta.url).href;

    // Glass material
    static GLASS_COLOR = 0xffffff;
    static GLASS_OPACITY = 0.20;
    static GLASS_METALNESS = 1.0;
    static GLASS_ROUGHNESS = 0.15;
    static GLASS_ENVIRONMENT_INTENSITY = 1.5;

    // Glass border material
    static BORDER_COLOR = 0x4f9e96;
    static BORDER_METALNESS = 0.8;
    static BORDER_ROUGHNESS = 0.1;
    static BORDER_ENVIRONMENT_INTENSITY = 1.5;

    constructor(renderer, scene, options = {}) {
        this.renderer = renderer;
        this.scene = scene;
        this.model = null;
        this.environment = null;
        this.templateTexture = null;
        this.start = null;
        this.loadReport = null;

        this.environmentUrl = options.environmentUrl ?? null;

        this.configureToneMapping =
            options.configureToneMapping ?? true;

        this.renderSettings = null;


        this.loader = new GLTFLoader();

        this.content = new MuseumContent(this, options);
        this.info = new MuseumInfo(this);
        this.artworks = [];
    }

    async loadEnvironment(
        url = this.environmentUrl ?? MuseumLoader.ENVIRONMENT_URL
    ) {
        if (this.environment) {
            return this.environment;
        }

        this.environment = await new HDRLoader().loadAsync(url);

        this.environment.mapping = THREE.EquirectangularReflectionMapping;
        this.environment.name = 'MuseumEnvironment';

        return this.environment;
    }

    async loadFiles(files, onProgress = null) {
        const resources = await MuseumLocalFiles.create(
            files
        );

        try {
            const url = resources.getUrl(
                resources.museum.name
            );

            return await this.load(
                url,
                onProgress,
                resources
            );
        } finally {
            // All GLBs and SVG textures are fully loaded
            // before releasing their temporary URLs.

            resources.dispose();
        }
    }

    async load(url, onProgress = null, resources = null) {
        const gltf = await this.loader.loadAsync(url, (event) => {
            if (onProgress && event.total > 0) {
                onProgress(THREE.MathUtils.clamp(
                    event.loaded / event.total,
                    0,
                    1
                ));
            }
        });


        const content = this.content.collect(gltf.scene);

        const assetsBase = this.content.getAssetsBase(url);

        // Configure the SVG texture before replacing the
        // original materials with lightmapped materials.
        await this.content.applyTemplates(
            gltf.scene,
            content,
            assetsBase,
            resources
        );

        const materials = new Set();

        gltf.scene.traverse((node) => {
            if (!node.isMesh) return;

            node.castShadow = false;
            node.receiveShadow = false;

            const entries = Array.isArray(node.material)
                ? node.material
                : [node.material];

            for (const material of entries) {
                if (material) {
                    materials.add(material);
                }
            }
        });

        const glassMaterials = [...materials].filter(
            (material) => this.getGlassType(material)
        );


        if (
            content.artworks.length ||
            glassMaterials.some(
                material => material.isMeshStandardMaterial
            )
        ) {
            await this.loadEnvironment(
                this.environmentUrl ??
                this.content.getAssetUrl(
                    'environment.hdr',
                    assetsBase
                )
            );
        }

        this.disposeModel();

        this.model = gltf.scene;
        this.templateTexture = content.atlasTexture;

        this.start = this.readStart(
            content.manifest?.start
        );

        for (const material of materials) {
            this.configureMaterial(material);
        }

        this.renderSettings = {
            toneMapping: this.renderer.toneMapping,
            toneMappingExposure: this.renderer.toneMappingExposure
        };

        await MuseumLightmaps.apply(
            gltf,
            this.renderSettings
        );

        if (this.configureToneMapping) {
            this.renderer.toneMapping =
                this.renderSettings.toneMapping;

            this.renderer.toneMappingExposure =
                this.renderSettings.toneMappingExposure;
        }

        console.table(glassMaterials.map((material) => ({
            name: material.name,
            type: material.type,
            glassType: this.getGlassType(material),
            color: material.color
                ? `#${material.color.getHexString()}`
                : null,
            opacity: material.opacity,
            transparent: material.transparent,
            metalness: material.metalness,
            roughness: material.roughness,
            environment: Boolean(material.envMap),
            environmentIntensity: material.envMapIntensity
        })));

        this.scene.add(this.model);
        this.model.updateMatrixWorld(true);


        this.addLightGlows(this.model);

        // External artworks are loaded after the museum-specific
        // material and glow configuration.
        this.artworks = await this.content.loadArtworks(
            this.model,
            content.artworks,
            assetsBase,
            this.environment,
            resources
        );

        this.model.updateMatrixWorld(true);

        this.loadReport = {
            local: Boolean(resources),

            artworksRequested: content.artworks.length,
            artworksLoaded: this.artworks.length,

            templateRequired: Boolean(
                content.templates.length ||
                content.infos.some(marker => marker.atlas)
            ),

            templateLoaded: Boolean(
                this.templateTexture
            )
        };

        console.info(
            '[Museum] Loading completed',
            this.loadReport
        );

        return this.model;
    }

    readStart(data) {
        if (!data) return null;

        if (
            !Array.isArray(data.position) ||
            data.position.length !== 3 ||
            !data.position.every(Number.isFinite) ||
            !Number.isFinite(data.yaw)
        ) {
            console.warn(
                '[Museum] Invalid start metadata'
            );

            return null;
        }

        return {
            position: [
                data.position[0],
                0,
                data.position[2]
            ],

            yaw: data.yaw
        };
    }

    getGlassType(material) {
        const type = material.userData?.museumGlass;

        if (type === 'glass' || type === 'border') {
            return type;
        }

        const name = (material.name || '')
            .trim()
            .toLowerCase();

        if (/^glass-border(?:\.|$)/.test(name)) {
            return 'border';
        }

        if (/^glass(?:\.|$)/.test(name)) {
            return 'glass';
        }

        return null;
    }

    configureGlassMaterial(material, type) {
        material.envMap = this.environment;

        material.depthTest = true;
        material.depthWrite = type === 'border';
        material.colorWrite = true;

        material.transparent = type === 'glass';
        material.blending = THREE.NormalBlending;
        material.premultipliedAlpha = false;

        material.alphaTest = 0;
        material.alphaHash = false;
        material.alphaToCoverage = false;

        material.metalnessMap = null;
        material.roughnessMap = null;
        material.alphaMap = null;
        material.forceSinglePass = true;

        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
            material.transmissionMap = null;
        }

        if (type === 'glass') {
            material.side = THREE.DoubleSide;
            material.opacity = MuseumLoader.GLASS_OPACITY;
            material.metalness = MuseumLoader.GLASS_METALNESS;
            material.roughness = MuseumLoader.GLASS_ROUGHNESS;
            material.envMapIntensity = MuseumLoader.GLASS_ENVIRONMENT_INTENSITY;

            if (MuseumLoader.GLASS_COLOR !== null) {
                material.color.set(MuseumLoader.GLASS_COLOR);
                material.map = null;
                material.vertexColors = false;
            }
        } else {
            material.opacity = 1;
            material.metalness = MuseumLoader.BORDER_METALNESS;
            material.roughness = MuseumLoader.BORDER_ROUGHNESS;
            material.envMapIntensity = MuseumLoader.BORDER_ENVIRONMENT_INTENSITY;

            if (MuseumLoader.BORDER_COLOR !== null) {
                material.color.set(MuseumLoader.BORDER_COLOR);
                material.map = null;
                material.vertexColors = false;
            }
        }

        material.needsUpdate = true;
    }

    static LIGHTMAP_ENABLED = true;
    static LIGHTMAP_INTENSITY = 1.0;
    static LIGHTMAP_EMISSIVE_INTENSITY = 1.0;

    configureLightmappedMaterial(material) {
        const intensity = material.lightMapIntensity;

        material.lightMapIntensity =
            intensity * MuseumLoader.LIGHTMAP_INTENSITY;

        material.emissiveIntensity *=
            MuseumLoader.LIGHTMAP_EMISSIVE_INTENSITY;

        material.envMap = null;
        material.toneMapped = true;

        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
            material.transmissionMap = null;
        }

        const enabled = MuseumLoader.LIGHTMAP_ENABLED;

        material.customProgramCacheKey = () =>
            `museum-lightmap-v2-${enabled}`;

        material.onBeforeCompile = (shader) => {
            const lighting = enabled
                ? `
                texture2D(
                    lightMap,
                    vLightMapUv
                ).rgb * lightMapIntensity
            `
                : 'vec3(1.0)';

            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <opaque_fragment>',
                `
                vec3 museumLighting = ${lighting};

                outgoingLight =
                    diffuseColor.rgb * museumLighting +
                    totalEmissiveRadiance;

                #include <opaque_fragment>
            `
            );
        };

        material.needsUpdate = true;
    }

    configureMaterial(material) {
        const glassType = this.getGlassType(material);

        if (glassType) {
            if (!material.isMeshStandardMaterial) {
                console.error(
                    `[Museum] Invalid glass material: ${material.name} (${material.type})`
                );

                return;
            }

            this.configureGlassMaterial(
                material,
                glassType
            );

            material.toneMapped = false;
            material.needsUpdate = true;

            return;
        }

        if (
            material.isMeshStandardMaterial &&
            material.userData.museumLightmapped &&
            material.lightMap
        ) {
            this.configureLightmappedMaterial(material);

            return;
        }

        if (material.isMeshBasicMaterial) {
            material.toneMapped = false;
        }

        material.needsUpdate = true;
    }

    static GLOW_ENABLED = true;
    static GLOW_COLOR = null;
    static GLOW_DEFAULT_COLOR = 0xffd36b;
    static GLOW_OPACITY = 0.55;
    static GLOW_SCALE = 4.0;
    static GLOW_MIN_SIZE = 0.15;
    static GLOW_MAX_SIZE = 4.0;
    static GLOW_OFFSET = 0.015;
    static GLOW_TEXTURE_SIZE = 256;
    static GLOW_FALLOFF = 1.8;

    isGlowMaterial(material) {
        if (!material) return false;

        return (
            material.userData?.museumGlow === true ||
            /^light(?:\.|$)/i.test(material.name.trim())
        );
    }

    getGlowColor(material) {
        if (MuseumLoader.GLOW_COLOR !== null) {
            return new THREE.Color(MuseumLoader.GLOW_COLOR);
        }

        const color = material.userData?.museumGlowColor;

        if (typeof color === 'number' && color !== 0) {
            return new THREE.Color(color);
        }

        if (
            material.emissive &&
            material.emissive.getHex() !== 0
        ) {
            return material.emissive.clone();
        }

        return new THREE.Color(MuseumLoader.GLOW_DEFAULT_COLOR);
    }

    createGlowTexture() {
        const size = MuseumLoader.GLOW_TEXTURE_SIZE;

        const data = new Uint8Array(size * size * 4);

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const nx = ((x + 0.5) / size) * 2 - 1;
                const ny = ((y + 0.5) / size) * 2 - 1;

                const distance = Math.sqrt(
                    nx * nx + ny * ny
                );

                const alpha = Math.pow(
                    Math.max(0, 1 - distance),
                    MuseumLoader.GLOW_FALLOFF
                );

                const offset = (x + y * size) * 4;

                data[offset] = 255;
                data[offset + 1] = 255;
                data[offset + 2] = 255;
                data[offset + 3] = Math.round(alpha * 255);
            }
        }

        const texture = new THREE.DataTexture(
            data,
            size,
            size
        );

        texture.name = 'MuseumGlowTexture';
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;

        return texture;
    }

    getGlowSurfaces(mesh, materialIndex) {
        const geometry = mesh.geometry;
        const position = geometry.getAttribute('position');

        if (!position) return [];

        const index = geometry.index;
        const count = index ? index.count : position.count;

        const ranges = Array.isArray(mesh.material)
            ? geometry.groups.filter(
                (group) => group.materialIndex === materialIndex
            )
            : [{ start: 0, count }];

        const tolerance = 0.00001;

        const triangles = [];
        const parents = [];
        const ranks = [];

        const edges = new Map();
        const vertices = new Map();

        const getVertex = (vertexIndex) => {
            if (vertices.has(vertexIndex)) {
                return vertices.get(vertexIndex);
            }

            const point = new THREE.Vector3()
                .fromBufferAttribute(position, vertexIndex)
                .applyMatrix4(mesh.matrixWorld);

            const key = [
                Math.round(point.x / tolerance),
                Math.round(point.y / tolerance),
                Math.round(point.z / tolerance)
            ].join(',');

            const vertex = { point, key };

            vertices.set(vertexIndex, vertex);

            return vertex;
        };

        // Disjoint-set data structure.
        const find = (index) => {
            while (parents[index] !== index) {
                parents[index] = parents[parents[index]];
                index = parents[index];
            }

            return index;
        };

        const union = (a, b) => {
            a = find(a);
            b = find(b);

            if (a === b) return;

            if (ranks[a] < ranks[b]) {
                [a, b] = [b, a];
            }

            parents[b] = a;

            if (ranks[a] === ranks[b]) {
                ranks[a]++;
            }
        };

        const registerEdge = (a, b, triangleIndex) => {
            const key = a < b
                ? `${a}|${b}`
                : `${b}|${a}`;

            if (edges.has(key)) {
                union(triangleIndex, edges.get(key));
            } else {
                edges.set(key, triangleIndex);
            }
        };

        const drawStart = geometry.drawRange.start;
        const drawEnd = drawStart + geometry.drawRange.count;

        const mirrored = mesh.matrixWorld.determinant() < 0;

        // Collect triangles and connect shared geometric edges.
        for (const range of ranges) {
            const start = Math.max(
                range.start,
                drawStart
            );

            const end = Math.min(
                range.start + range.count,
                drawEnd,
                count
            );

            for (let i = start; i + 2 < end; i += 3) {
                const ia = index ? index.getX(i) : i;
                const ib = index ? index.getX(i + 1) : i + 1;
                const ic = index ? index.getX(i + 2) : i + 2;

                const a = getVertex(ia);
                const b = getVertex(ib);
                const c = getVertex(ic);

                const ab = new THREE.Vector3()
                    .subVectors(b.point, a.point);

                const ac = new THREE.Vector3()
                    .subVectors(c.point, a.point);

                const normal = new THREE.Vector3()
                    .crossVectors(ab, ac);

                const area = normal.length() * 0.5;

                if (area <= 0.0000001) continue;

                normal.normalize();

                if (mirrored) {
                    normal.negate();
                }

                const center = new THREE.Vector3()
                    .copy(a.point)
                    .add(b.point)
                    .add(c.point)
                    .divideScalar(3);

                const triangleIndex = triangles.length;

                triangles.push({
                    a: a.point,
                    b: b.point,
                    c: c.point,
                    center,
                    normal,
                    area
                });

                parents.push(triangleIndex);
                ranks.push(0);

                registerEdge(a.key, b.key, triangleIndex);
                registerEdge(b.key, c.key, triangleIndex);
                registerEdge(c.key, a.key, triangleIndex);
            }
        }

        // Aggregate each connected component independently.
        const components = new Map();

        for (let i = 0; i < triangles.length; i++) {
            const root = find(i);
            const triangle = triangles[i];

            if (!components.has(root)) {
                components.set(root, {
                    bounds: new THREE.Box3(),
                    center: new THREE.Vector3(),
                    normal: new THREE.Vector3(),
                    largestCenter: new THREE.Vector3(),
                    largestNormal: new THREE.Vector3(),
                    largestArea: 0,
                    totalArea: 0
                });
            }

            const component = components.get(root);

            component.bounds.expandByPoint(triangle.a);
            component.bounds.expandByPoint(triangle.b);
            component.bounds.expandByPoint(triangle.c);

            component.center.addScaledVector(
                triangle.center,
                triangle.area
            );

            component.normal.addScaledVector(
                triangle.normal,
                triangle.area
            );

            component.totalArea += triangle.area;

            if (triangle.area > component.largestArea) {
                component.largestArea = triangle.area;

                component.largestCenter.copy(
                    triangle.center
                );

                component.largestNormal.copy(
                    triangle.normal
                );
            }
        }

        const surfaces = [];

        // Calculate one glow surface per connected component.
        for (const component of components.values()) {
            if (
                component.totalArea <= 0 ||
                component.bounds.isEmpty()
            ) {
                continue;
            }

            component.center.divideScalar(
                component.totalArea
            );

            if (
                component.normal.length() <
                component.totalArea * 0.2
            ) {
                component.center.copy(
                    component.largestCenter
                );

                component.normal.copy(
                    component.largestNormal
                );
            }

            component.normal.normalize();

            surfaces.push({
                center: component.center,
                normal: component.normal,
                bounds: component.bounds,
                area: component.totalArea
            });
        }

        return surfaces;
    }

    addLightGlows(model) {
        if (!MuseumLoader.GLOW_ENABLED) return;

        model.updateMatrixWorld(true);

        const glows = [];
        const size = new THREE.Vector3();

        model.traverseVisible((node) => {
            if (!node.isMesh || node.isInstancedMesh) return;

            const materials = Array.isArray(node.material)
                ? node.material
                : [node.material];

            materials.forEach((material, materialIndex) => {
                if (!this.isGlowMaterial(material)) return;

                const surfaces = this.getGlowSurfaces(
                    node,
                    materialIndex
                );

                if (!surfaces.length) return;

                const color = this.getGlowColor(material);

                for (const surface of surfaces) {
                    if (material.side === THREE.BackSide) {
                        surface.normal.negate();
                    }

                    surface.bounds.getSize(size);

                    const diameter = THREE.MathUtils.clamp(
                        size.length() * MuseumLoader.GLOW_SCALE,
                        MuseumLoader.GLOW_MIN_SIZE,
                        MuseumLoader.GLOW_MAX_SIZE
                    );

                    const center = surface.center
                        .clone()
                        .addScaledVector(
                            surface.normal,
                            MuseumLoader.GLOW_OFFSET
                        );

                    glows.push({
                        center,
                        diameter,
                        color
                    });
                }
            });
        });

        if (!glows.length) return;

        const geometry = new THREE.PlaneGeometry(1, 1);

        // Conservative bounds for camera-facing billboards.
        const radius = Math.SQRT1_2;

        geometry.boundingBox = new THREE.Box3(
            new THREE.Vector3(-radius, -radius, -radius),
            new THREE.Vector3(radius, radius, radius)
        );

        geometry.boundingSphere = new THREE.Sphere(
            new THREE.Vector3(),
            radius
        );

        const material = new THREE.MeshBasicMaterial({
            name: 'MuseumInstancedGlowMaterial',

            color: 0xffffff,
            map: this.createGlowTexture(),
            opacity: MuseumLoader.GLOW_OPACITY,

            transparent: true,
            blending: THREE.AdditiveBlending,

            side: THREE.FrontSide,
            forceSinglePass: true,

            depthTest: true,
            depthWrite: false,

            toneMapped: false,
            fog: false
        });

        material.customProgramCacheKey = () =>
            'museum-instanced-glow-v1';

        material.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader.replace(
                '#include <project_vertex>',
                `
                mat4 museumWorldMatrix =
                    modelMatrix * instanceMatrix;

                vec4 mvPosition =
                    modelViewMatrix *
                    instanceMatrix *
                    vec4(0.0, 0.0, 0.0, 1.0);

                vec2 museumSize = vec2(
                    length(museumWorldMatrix[0].xyz),
                    length(museumWorldMatrix[1].xyz)
                );

                mvPosition.xy +=
                    transformed.xy * museumSize;

                gl_Position =
                    projectionMatrix * mvPosition;
            `
            );
        };

        const mesh = new THREE.InstancedMesh(
            geometry,
            material,
            glows.length
        );

        mesh.name = 'MuseumLightGlows';

        mesh.userData.isMuseumGlowBatch = true;

        mesh.castShadow = false;
        mesh.receiveShadow = false;

        mesh.renderOrder = 1;

        // Instance transformations are stored in world space.
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(model.matrixWorld).invert();

        const matrix = new THREE.Matrix4();
        const rotation = new THREE.Quaternion();
        const scale = new THREE.Vector3();

        for (let i = 0; i < glows.length; i++) {
            const glow = glows[i];

            scale.setScalar(glow.diameter);

            matrix.compose(
                glow.center,
                rotation,
                scale
            );

            mesh.setMatrixAt(i, matrix);
            mesh.setColorAt(i, glow.color);
        }

        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;

        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();

        model.add(mesh);
        mesh.updateWorldMatrix(true, false);

        console.info('[Museum] Instanced glows generated', {
            glows: glows.length,
            previousDrawCalls: glows.length,
            drawCalls: 1
        });
    }


    disposeModel() {
        this.info.dispose();
        this.artworks = [];

        this.start = null;
        this.loadReport = null;

        if (!this.model) return;


        const geometries = new Set();
        const materials = new Set();
        const textures = new Set();

        if (this.templateTexture) {
            textures.add(this.templateTexture);
        }
        const skeletons = new Set();

        this.model.traverse(node => {
            if (
                !node.isMesh &&
                !node.isSprite &&
                !node.isLine &&
                !node.isPoints
            ) {
                return;
            }

            if (node.isInstancedMesh) {
                node.dispose();
            }

            if (node.isSkinnedMesh && node.skeleton) {
                skeletons.add(node.skeleton);
            }

            if (!node.isSprite && node.geometry) {
                geometries.add(node.geometry);
            }

            const entries = Array.isArray(node.material)
                ? node.material
                : [node.material];

            for (const material of entries) {
                if (!material) continue;

                materials.add(material);

                for (const value of Object.values(material)) {
                    if (
                        value?.isTexture &&
                        value !== this.environment
                    ) {
                        textures.add(value);
                    }
                }
            }
        });

        this.model.removeFromParent();

        for (const skeleton of skeletons) {
            skeleton.dispose();
        }

        for (const geometry of geometries) {
            geometry.dispose();
        }

        for (const material of materials) {
            material.dispose();
        }

        for (const texture of textures) {
            texture.dispose();
        }

        this.templateTexture = null;
        this.model = null;
    }

    dispose() {
        this.disposeModel();

        if (this.environment) {
            this.environment.dispose();
            this.environment = null;
        }

        this.renderSettings = null;
    }
}
