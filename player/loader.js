import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export class MuseumLoader {
    static MAX_PIXEL_RATIO = 2;
    static ENVIRONMENT_URL = new URL('./environment.hdr', import.meta.url).href;

    // Glass material
    static GLASS_COLOR = 0xffffff;
    static GLASS_OPACITY = 0.20;
    static GLASS_METALNESS = 0.8;
    static GLASS_ROUGHNESS = 0.2;
    static GLASS_ENVIRONMENT_INTENSITY = 1.5;

    // Glass border material
    static BORDER_COLOR = 0x4f9e96;
    static BORDER_METALNESS = 0.8;
    static BORDER_ROUGHNESS = 0.1;
    static BORDER_ENVIRONMENT_INTENSITY = 1.5;

    constructor(canvas, scene) {
        this.canvas = canvas;
        this.scene = scene;
        this.model = null;
        this.environment = null;
        this.camera = null;
        this.previousTime = null;

        this.loader = new GLTFLoader();

        this.renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: false,
            powerPreference: 'high-performance'
        });

        this.renderer.setPixelRatio(
            Math.min(window.devicePixelRatio || 1, MuseumLoader.MAX_PIXEL_RATIO)
        );

        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.NoToneMapping;
        this.renderer.shadowMap.enabled = false;

        this.onResize = () => this.resize();

        window.addEventListener('resize', this.onResize);
    }

    async loadEnvironment() {
        if (this.environment) {
            return this.environment;
        }

        this.environment = await new HDRLoader().loadAsync(
            MuseumLoader.ENVIRONMENT_URL
        );

        this.environment.mapping = THREE.EquirectangularReflectionMapping;
        this.environment.name = 'MuseumEnvironment';

        return this.environment;
    }

    async load(url, onProgress = null) {
        const gltf = await this.loader.loadAsync(url, (event) => {
            if (onProgress && event.total > 0) {
                onProgress(event.loaded / event.total);
            }
        });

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

        if (glassMaterials.some((material) => material.isMeshStandardMaterial)) {
            await this.loadEnvironment();
        }

        this.disposeModel();

        this.model = gltf.scene;

        for (const material of materials) {
            this.configureMaterial(material);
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

        return this.model;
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

    configureMaterial(material) {
        const glassType = this.getGlassType(material);

        if (glassType) {
            if (!material.isMeshStandardMaterial) {
                console.error(
                    `[Museum] Invalid glass material: ${material.name} (${material.type})`
                );

                return;
            }

            this.configureGlassMaterial(material, glassType);

            return;
        }

        if (material.isMeshBasicMaterial) {
            material.toneMapped = false;
        }

        material.needsUpdate = true;
    }

    resize() {
        if (!this.camera) return;

        const width = Math.max(this.canvas.clientWidth, 1);
        const height = Math.max(this.canvas.clientHeight, 1);

        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();

        this.renderer.setSize(width, height, false);
    }

    start(camera, update) {
        this.camera = camera;
        this.previousTime = null;

        this.resize();

        this.renderer.setAnimationLoop((time) => {
            const delta = this.previousTime === null
                ? 0
                : Math.min((time - this.previousTime) / 1000, 0.05);

            this.previousTime = time;

            update?.(delta);

            this.renderer.render(this.scene, this.camera);
        });
    }

    stop() {
        this.renderer.setAnimationLoop(null);
        this.previousTime = null;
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

        const group = new THREE.Group();

        group.name = 'MuseumLightGlows';
        group.userData.isMuseumGlowGroup = true;

        const rootScale = model.getWorldScale(
            new THREE.Vector3()
        );

        let texture = null;
        let count = 0;

        const glowMaterials = new Map();

        const getGlowMaterial = (source) => {
            if (glowMaterials.has(source.uuid)) {
                return glowMaterials.get(source.uuid);
            }

            if (!texture) {
                texture = this.createGlowTexture();
            }

            const material = new THREE.SpriteMaterial({
                name: `${source.name}-glow`,
                map: texture,
                color: this.getGlowColor(source),
                opacity: MuseumLoader.GLOW_OPACITY,

                transparent: true,
                blending: THREE.AdditiveBlending,

                depthTest: true,
                depthWrite: false,

                toneMapped: false,
                fog: false,
                sizeAttenuation: true
            });

            glowMaterials.set(source.uuid, material);

            return material;
        };

        model.traverseVisible((node) => {
            if (!node.isMesh) return;

            const materials = Array.isArray(node.material)
                ? node.material
                : [node.material];

            materials.forEach((material, materialIndex) => {
                if (!this.isGlowMaterial(material)) {
                    return;
                }

                const surfaces = this.getGlowSurfaces(
                    node,
                    materialIndex
                );

                if (!surfaces.length) return;

                const glowMaterial = getGlowMaterial(
                    material
                );

                surfaces.forEach((surface, surfaceIndex) => {
                    if (material.side === THREE.BackSide) {
                        surface.normal.negate();
                    }

                    const size = surface.bounds.getSize(
                        new THREE.Vector3()
                    );

                    const diameter = THREE.MathUtils.clamp(
                        size.length() * MuseumLoader.GLOW_SCALE,
                        MuseumLoader.GLOW_MIN_SIZE,
                        MuseumLoader.GLOW_MAX_SIZE
                    );

                    const sprite = new THREE.Sprite(
                        glowMaterial
                    );

                    sprite.name =
                        `${node.name}-glow-${materialIndex}-${surfaceIndex}`;

                    sprite.userData.isMuseumGlow = true;

                    const center = surface.center
                        .clone()
                        .addScaledVector(
                            surface.normal,
                            MuseumLoader.GLOW_OFFSET
                        );

                    model.worldToLocal(center);

                    sprite.position.copy(center);

                    sprite.scale.set(
                        diameter / Math.max(
                            Math.abs(rootScale.x),
                            0.0001
                        ),
                        diameter / Math.max(
                            Math.abs(rootScale.y),
                            0.0001
                        ),
                        1
                    );

                    group.add(sprite);

                    count++;
                });

                console.info(
                    `[Museum] ${node.name}: ${surfaces.length} emissive surfaces detected`
                );
            });
        });

        if (count > 0) {
            model.add(group);

            console.info(
                `[Museum] ${count} emissive glow sprites generated`
            );
        }
    }

    disposeModel() {
        if (!this.model) return;

        const geometries = new Set();
        const materials = new Set();
        const textures = new Set();

        this.model.traverse((node) => {
            if (!node.isMesh && !node.isSprite) return;

            if (node.isMesh && node.geometry) {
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

        this.scene.remove(this.model);

        for (const geometry of geometries) {
            geometry.dispose();
        }

        for (const material of materials) {
            material.dispose();
        }

        for (const texture of textures) {
            texture.dispose();
        }

        this.model = null;
    }

    dispose() {
        this.stop();
        this.disposeModel();

        window.removeEventListener('resize', this.onResize);

        if (this.environment) {
            this.environment.dispose();
            this.environment = null;
        }

        this.renderer.dispose();
    }
}