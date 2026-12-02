import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

export class MuseumContent {
    static TEMPLATE_RESOLUTION = 4096;
    static TEMPLATE_ANISOTROPY = 8;
    static TEMPLATE_ALPHA_TEST = 0.005;

    constructor(loader, options = {}) {
        this.loader = loader;

        this.assetsUrl = options.assetsUrl ?? null;
        this.templateUrl = options.templateUrl ?? null;

        this.templateResolution =
            options.templateResolution ??
            MuseumContent.TEMPLATE_RESOLUTION;
    }

    getAssetsBase(modelUrl) {
        let base;

        if (this.assetsUrl) {
            base = new URL(
                this.assetsUrl,
                document.baseURI
            );
        } else {
            const model = new URL(
                modelUrl,
                document.baseURI
            );

            if (
                model.protocol === 'blob:' ||
                model.protocol === 'data:'
            ) {
                base = new URL(
                    './assets/',
                    document.baseURI
                );
            } else {
                base = new URL('./', model);
            }
        }

        if (!base.pathname.endsWith('/')) {
            base.pathname += '/';
        }

        return base;
    }

    getAssetUrl(filename, base, resources = null) {
        if (
            typeof filename !== 'string' ||
            !filename.trim() ||
            filename === '.' ||
            filename === '..' ||
            /[\/\\]/.test(filename)
        ) {
            throw new Error('Invalid asset filename: ' + filename);
        }

        if (resources) {
            return resources.getUrl(filename);
        }

        return new URL(
            encodeURIComponent(filename),
            base
        ).href;
    }

    collect(model) {
        const templates = [];
        const infos = new Map();
        const artworks = new Map();

        let manifest = null;

        model.traverse(node => {
            if (
                node.userData?.museum?.format ===
                'my-virtual-museum'
            ) {
                manifest = node.userData.museum;
            }

            if (!node.isMesh) return;

            const marker = node.userData.museumMarker;

            if (!marker) return;

            if (marker.type === 'template') {
                templates.push(node);
            }

            if (marker.type === 'info') {
                infos.set(
                    marker.id ?? node.uuid,
                    marker
                );
            }
        });

        for (const instance of manifest?.instances ?? []) {
            for (const marker of instance.markers ?? []) {
                const id = marker.id ??
                    instance.instanceId + '/' + marker.key;

                if (marker.type === 'info') {
                    infos.set(id, marker);
                }

                if (
                    marker.type === 'artwork' &&
                    marker.artwork?.filename
                ) {
                    artworks.set(id, {
                        id,
                        marker,
                        instance,
                        data: marker.artwork
                    });
                }
            }
        }

        // Preserve compatibility with museums exported before version 6.

        if ((manifest?.version ?? 0) < 6) {
            for (const [id, marker] of infos) {
                if (!marker.artwork?.filename) continue;

                artworks.set(id, {
                    id,
                    marker,
                    instance: null,
                    data: marker.artwork
                });
            }
        }

        return {
            manifest,
            templates,
            infos: [...infos.values()],
            artworks: [...artworks.values()],
            atlasTexture: null
        };
    }

    async loadTemplateTexture(url) {
        const response = await fetch(url);

        if (!response.ok) {
            throw new Error(
                'Unable to load template SVG: HTTP ' +
                response.status
            );
        }

        const svg = await response.text();

        const blob = new Blob(
            [svg],
            { type: 'image/svg+xml;charset=utf-8' }
        );

        const objectUrl = URL.createObjectURL(blob);

        try {
            const image = new Image();

            await new Promise((resolve, reject) => {
                image.onload = resolve;

                image.onerror = () => {
                    reject(new Error('Invalid template SVG'));
                };

                image.src = objectUrl;
            });

            const width = image.naturalWidth;
            const height = image.naturalHeight;

            if (!width || !height) {
                throw new Error('Invalid SVG dimensions');
            }

            const renderer = this.loader.renderer;

            const resolution = Math.max(
                1,
                Math.min(
                    this.templateResolution,
                    renderer.capabilities.maxTextureSize
                )
            );

            const ratio = resolution / Math.max(width, height);

            const canvas = document.createElement('canvas');

            canvas.width = Math.max(
                1,
                Math.round(width * ratio)
            );

            canvas.height = Math.max(
                1,
                Math.round(height * ratio)
            );

            const context = canvas.getContext('2d', {
                alpha: true
            });

            if (!context) {
                throw new Error('Unable to create template canvas');
            }

            context.clearRect(
                0,
                0,
                canvas.width,
                canvas.height
            );

            context.drawImage(
                image,
                0,
                0,
                canvas.width,
                canvas.height
            );

            const texture = new THREE.CanvasTexture(canvas);

            texture.name = 'MuseumTemplateAtlas';

            // The exported GLB uses top-left UV coordinates.
            texture.flipY = false;
            texture.channel = 0;
            texture.colorSpace = THREE.SRGBColorSpace;

            texture.wrapS = THREE.ClampToEdgeWrapping;
            texture.wrapT = THREE.ClampToEdgeWrapping;

            texture.magFilter = THREE.LinearFilter;
            texture.minFilter = THREE.LinearMipmapLinearFilter;

            texture.generateMipmaps = true;
            texture.premultiplyAlpha = false;

            texture.anisotropy = Math.min(
                MuseumContent.TEMPLATE_ANISOTROPY,
                renderer.capabilities.getMaxAnisotropy()
            );

            texture.needsUpdate = true;

            console.info('[Museum] Template atlas loaded', {
                width: canvas.width,
                height: canvas.height,
                anisotropy: texture.anisotropy
            });

            return texture;
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    configureTemplateMaterial(material, texture) {
        material.map = texture;

        material.color?.setHex(0xffffff);

        material.opacity = 1;
        material.transparent = true;
        material.visible = true;

        material.alphaMap = null;
        material.alphaTest = MuseumContent.TEMPLATE_ALPHA_TEST;
        material.alphaHash = false;
        material.alphaToCoverage = false;

        material.blending = THREE.NormalBlending;
        material.premultipliedAlpha = false;

        material.depthTest = true;
        material.depthWrite = false;
        material.colorWrite = true;

        material.vertexColors = false;
        material.forceSinglePass = true;

        material.emissive?.setHex(0x000000);

        if (material.isMeshStandardMaterial) {
            material.emissiveIntensity = 0;
            material.emissiveMap = null;

            material.metalness = 0;
            material.roughness = 1;

            material.normalMap = null;
            material.roughnessMap = null;
            material.metalnessMap = null;
            material.aoMap = null;
        }

        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
            material.transmissionMap = null;
        }

        material.userData.museumTemplate = true;
        material.needsUpdate = true;
    }

    async applyTemplates(
        model,
        content,
        assetsBase,
        resources = null
    ) {
        const hasInfoAtlas = content.infos.some(
            marker => marker.atlas
        );

        if (!content.templates.length && !hasInfoAtlas) {
            return 0;
        }

        const filename =
            content.manifest?.templateAtlas?.filename ??
            'template.svg';

        let texture;

        try {
            const url = resources
                ? this.getAssetUrl(
                    filename,
                    assetsBase,
                    resources
                )
                : this.templateUrl
                    ? new URL(
                        this.templateUrl,
                        document.baseURI
                    ).href
                    : this.getAssetUrl(
                        filename,
                        assetsBase
                    );

            texture = await this.loadTemplateTexture(url);
        } catch (error) {
            console.warn(
                '[Museum] Template atlas unavailable:',
                error
            );

            return 0;
        }

        const replacements = new Map();
        const originals = new Set();

        let count = 0;

        const replaceMaterial = source => {
            if (!source) return source;

            if (!replacements.has(source)) {
                const material = source.clone();

                this.configureTemplateMaterial(
                    material,
                    texture
                );

                replacements.set(source, material);
                originals.add(source);
            }

            return replacements.get(source);
        };

        for (const mesh of content.templates) {
            if (!mesh.geometry.hasAttribute('uv')) {
                console.warn(
                    '[Museum] Missing template UV0:',
                    mesh.name
                );

                continue;
            }

            if (!mesh.geometry.hasAttribute('uv1')) {
                console.warn(
                    '[Museum] Missing template lightmap UV1:',
                    mesh.name
                );
            }

            mesh.material = Array.isArray(mesh.material)
                ? mesh.material.map(replaceMaterial)
                : replaceMaterial(mesh.material);

            mesh.castShadow = false;
            mesh.receiveShadow = false;

            count++;
        }

        const usedMaterials = new Set();

        model.traverse(node => {
            if (!node.isMesh) return;

            for (const material of [].concat(node.material || [])) {
                usedMaterials.add(material);
            }
        });

        for (const material of originals) {
            if (!usedMaterials.has(material)) {
                material.dispose();
            }
        }

        content.atlasTexture = texture;

        console.info('[Museum] Templates configured', {
            templates: count,
            materials: replacements.size
        });

        return count;
    }

    isVector(value, size) {
        return (
            Array.isArray(value) &&
            value.length === size &&
            value.every(Number.isFinite)
        );
    }

    configureArtwork(root, entry, environment) {
        const data = entry.data;

        root.name = entry.marker.name || data.filename;

        root.userData.museumArtwork = {
            markerId: entry.id,
            name: entry.marker.name || data.filename,
            instanceId: entry.instance?.instanceId ?? null,
            filename: data.filename
        };

        if (this.isVector(data.position, 3)) {
            root.position.fromArray(data.position);
        }

        if (!entry.instance && this.isVector(data.quaternion, 4)) {
            root.quaternion.fromArray(
                data.quaternion
            ).normalize();
        }

        if (!entry.instance && this.isVector(data.scale, 3)) {
            root.scale.fromArray(data.scale);
        }

        root.traverse(node => {
            // External lights must not alter the museum lighting.
            if (node.isLight) {
                node.visible = false;
            }

            if (!node.isMesh) return;

            node.castShadow = false;
            node.receiveShadow = false;

            for (const material of [].concat(node.material || [])) {
                if (!material?.isMeshStandardMaterial) continue;

                if (!material.envMap && environment) {
                    material.envMap = environment;
                }

                material.needsUpdate = true;
            }
        });

        root.updateMatrixWorld(true);
    }

    createArtworkParent(instance) {
        const parent = new THREE.Group();

        parent.name =
            instance.assetId + '/Artworks';

        parent.userData.assetId =
            instance.assetId;

        parent.userData.instanceId =
            instance.instanceId;

        parent.userData.isMuseumArtworkParent = true;

        if (this.isVector(instance.position, 3)) {
            parent.position.fromArray(
                instance.position
            );
        }

        if (this.isVector(instance.quaternion, 4)) {
            parent.quaternion.fromArray(
                instance.quaternion
            ).normalize();
        }

        if (this.isVector(instance.scale, 3)) {
            parent.scale.fromArray(
                instance.scale
            );
        }

        return parent;
    }

    async loadArtworks(
        model,
        entries,
        assetsBase,
        environment,
        resources = null
    ) {
        if (!entries.length) return [];

        const cache = new Map();

        const loadSource = filename => {
            const url = this.getAssetUrl(
                filename,
                assetsBase,
                resources
            );

            if (!cache.has(url)) {
                cache.set(
                    url,
                    this.loader.loader.loadAsync(url)
                );
            }

            return cache.get(url);
        };

        const loaded = await Promise.all(
            entries.map(async entry => {
                try {
                    const gltf = await loadSource(
                        entry.data.filename
                    );

                    const root = new THREE.Group();

                    root.add(clone(gltf.scene));

                    this.configureArtwork(
                        root,
                        entry,
                        environment
                    );

                    return { root, entry };
                } catch (error) {
                    console.warn(
                        '[Museum] Artwork unavailable:',
                        entry.data.filename,
                        error
                    );

                    return null;
                }
            })
        );

        const results = loaded.filter(Boolean);

        const artworks = results.map(
            result => result.root
        );

        const group = new THREE.Group();

        group.name = 'MuseumArtworks';
        group.userData.isMuseumArtworkGroup = true;

        const parents = new Map();

        for (const { root, entry } of results) {
            if (!entry.instance) {
                group.add(root);
                continue;
            }

            const instance = entry.instance;

            const key =
                instance.instanceId ?? instance;

            let parent = parents.get(key);

            if (!parent) {
                parent = this.createArtworkParent(instance);

                parents.set(key, parent);

                group.add(parent);
            }

            parent.add(root);
        }

        if (artworks.length) {
            model.add(group);
            group.updateMatrixWorld(true);
        }

        console.info('[Museum] Artworks loaded', {
            requested: entries.length,
            loaded: artworks.length,
            uniqueFiles: cache.size,
            failed: entries.length - artworks.length
        });

        return artworks;
    }
}
