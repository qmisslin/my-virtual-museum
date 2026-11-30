import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

class ProjectMigration {
    static directory = fileURLToPath(new URL('./', import.meta.url));
    static files = new Map();

    static read(path) {
        return this.files.get(path) ??
            readFileSync(resolve(this.directory, path), 'utf8')
                .replaceAll('\r\n', '\n');
    }

    static stage(path, content) {
        this.files.set(path, content.trim() + '\n');
    }

    static patch(path, pattern, replacement) {
        const source = this.read(path);
        const count = source.split(pattern).length - 1;

        if (count !== 1) {
            throw new Error(
                path + ': expected one occurrence, found ' +
                count + ': ' + pattern
            );
        }

        this.stage(
            path,
            source.replace(pattern, () => replacement)
        );
    }

    static replaceSection(path, start, end, replacement) {
        const source = this.read(path);
        const first = source.indexOf(start);
        const last = source.indexOf(end, first + start.length);

        if (first === -1 || last === -1) {
            throw new Error(path + ': missing section: ' + start);
        }

        this.stage(
            path,
            source.slice(0, first) +
            replacement +
            source.slice(last)
        );
    }

    static updateEditorCSS() {
        this.stage(
            'editor/style.css',
            this.read('editor/style.css') + String.raw`

#marker-layer .marker-label,
#selection-panel button,
#category-filters button {
    background: #fff;
    color: #000;
    box-shadow: none;
    text-shadow: none;
}

#marker-layer .marker-label {
    padding: 3px 6px;
    border-radius: 4px;
}

#marker-layer .marker-label:hover,
#marker-layer .marker-label:active,
#selection-panel button:hover,
#category-filters button:hover {
    background: #394e63;
    color: #fff;
    border-color: #394e63;
}

#selection-panel button.active,
#category-filters button[aria-pressed="true"] {
    border-color: #394e63;
}

#category-filters button[aria-pressed="false"] {
    opacity: 0.45;
}

#category-filters button[aria-pressed="false"]:hover {
    opacity: 1;
}
`
        );
    }

    static createContent() {
        this.stage('player/src/content.js', String.raw`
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
                base = new URL('./assets/', model);
            }
        }

        if (!base.pathname.endsWith('/')) {
            base.pathname += '/';
        }

        return base;
    }

    getAssetUrl(filename, base) {
        if (
            typeof filename !== 'string' ||
            !filename.trim() ||
            filename === '.' ||
            filename === '..' ||
            /[\/\\]/.test(filename)
        ) {
            throw new Error('Invalid asset filename: ' + filename);
        }

        return new URL(
            encodeURIComponent(filename),
            base
        ).href;
    }

    collect(model) {
        const templates = [];
        const infos = new Map();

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
                if (marker.type !== 'info') continue;

                const id = marker.id ??
                    instance.instanceId + '/' + marker.key;

                infos.set(id, marker);
            }
        }

        const artworks = [];

        for (const [id, marker] of infos) {
            if (!marker.artwork?.filename) continue;

            artworks.push({
                id,
                marker,
                data: marker.artwork
            });
        }

        return {
            manifest,
            templates,
            artworks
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

    async applyTemplates(model, content, assetsBase) {
        if (!content.templates.length) return 0;

        const filename =
            content.manifest?.templateAtlas?.filename ??
            'template.svg';

        let texture;

        try {
            const url = this.templateUrl
                ? new URL(
                    this.templateUrl,
                    document.baseURI
                ).href
                : this.getAssetUrl(filename, assetsBase);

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

        if (!count) {
            texture.dispose();
        }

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
            name: entry.marker.name ?? '',
            description: entry.marker.description ?? '',
            filename: data.filename
        };

        if (this.isVector(data.position, 3)) {
            root.position.fromArray(data.position);
        }

        if (this.isVector(data.quaternion, 4)) {
            root.quaternion.fromArray(
                data.quaternion
            ).normalize();
        }

        if (this.isVector(data.scale, 3)) {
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

    async loadArtworks(model, entries, assetsBase, environment) {
        if (!entries.length) return [];

        const cache = new Map();

        const loadSource = filename => {
            const url = this.getAssetUrl(filename, assetsBase);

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

                    return root;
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

        const artworks = loaded.filter(Boolean);

        const group = new THREE.Group();

        group.name = 'MuseumArtworks';
        group.userData.isMuseumArtworkGroup = true;

        for (const artwork of artworks) {
            group.add(artwork);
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
`);
    }

    static createInfo() {
        this.stage('player/src/info.js', String.raw`
import * as THREE from 'three';

export class MuseumInfo {
    static WIDTH = 1024;
    static MAX_TEXTURE_SIZE = 4096;

    static PADDING = 48;
    static TITLE_SIZE = 44;
    static TITLE_LINE_HEIGHT = 56;
    static BODY_SIZE = 32;
    static BODY_LINE_HEIGHT = 44;

    static TITLE_GAP = 24;
    static SCREEN_FRACTION = 0.7;

    constructor(loader) {
        this.loader = loader;

        this.raycaster = new THREE.Raycaster();
        this.center = new THREE.Vector2(0, 0);

        this.cameraPosition = new THREE.Vector3();

        this.sprite = null;
        this.currentMarker = null;
    }

    isVisible(object) {
        let parent = object;

        while (parent) {
            if (!parent.visible) return false;

            parent = parent.parent;
        }

        return true;
    }

    getHitMaterial(hit) {
        const material = hit.object.material;

        return Array.isArray(material)
            ? material[hit.face?.materialIndex ?? 0]
            : material;
    }

    pick(camera) {
        const model = this.loader.model;

        if (!model) return null;

        camera.updateWorldMatrix(true, false);
        model.updateWorldMatrix(true, true);

        this.raycaster.near = camera.near ?? 0;
        this.raycaster.far = camera.far ?? Infinity;

        this.raycaster.setFromCamera(
            this.center,
            camera
        );

        const intersections =
            this.raycaster.intersectObject(model, true);

        for (const hit of intersections) {
            const object = hit.object;

            if (!object.isMesh) continue;
            if (!this.isVisible(object)) continue;

            if (object.userData.isMuseumGlowBatch) {
                continue;
            }

            const material = this.getHitMaterial(hit);

            if (!material?.visible) continue;

            const marker = object.userData.museumMarker;

            if (marker?.type === 'info') {
                return {
                    marker,
                    point: hit.point.clone(),
                    object
                };
            }

            if (marker?.type === 'template') {
                continue;
            }

            // Transparent surfaces do not block info selection.
            if (
                material.transparent ||
                material.opacity === 0
            ) {
                continue;
            }

            // The nearest opaque surface blocks hidden info markers.
            return null;
        }

        return null;
    }

    interact(camera) {
        const hit = this.pick(camera);

        if (!hit) {
            this.close();
            return null;
        }

        const id = hit.marker.id ?? hit.object.uuid;

        if (this.currentMarker === id) {
            this.close();
            return null;
        }

        this.show(
            hit.marker,
            hit.point,
            camera,
            id
        );

        return hit.marker;
    }

    wrapText(context, text, maxWidth) {
        const lines = [];

        for (const paragraph of String(text).split(/\r?\n/)) {
            const words = paragraph.trim().split(/\s+/);

            let line = '';

            for (const word of words) {
                if (!word) continue;

                const candidate = line
                    ? line + ' ' + word
                    : word;

                if (
                    context.measureText(candidate).width <=
                    maxWidth
                ) {
                    line = candidate;
                    continue;
                }

                if (line) {
                    lines.push(line);
                    line = '';
                }

                if (
                    context.measureText(word).width <=
                    maxWidth
                ) {
                    line = word;
                    continue;
                }

                // Wrap long words without losing their content.
                for (const character of Array.from(word)) {
                    const fragment = line + character;

                    if (
                        line &&
                        context.measureText(fragment).width >
                        maxWidth
                    ) {
                        lines.push(line);
                        line = character;
                    } else {
                        line = fragment;
                    }
                }
            }

            lines.push(line);
        }

        return lines;
    }

    createTexture(marker) {
        const width = MuseumInfo.WIDTH;
        const padding = MuseumInfo.PADDING;
        const contentWidth = width - padding * 2;

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', {
            alpha: true
        });

        if (!context) {
            throw new Error('Unable to create info canvas');
        }

        const titleFont =
            '600 ' + MuseumInfo.TITLE_SIZE + 'px sans-serif';

        const bodyFont =
            MuseumInfo.BODY_SIZE + 'px sans-serif';

        const title = String(marker.name ?? '').trim();
        const description = String(marker.description ?? '');

        context.font = titleFont;

        const titleLines = this.wrapText(
            context,
            title,
            contentWidth
        );

        context.font = bodyFont;

        const bodyLines = description
            ? this.wrapText(
                context,
                description,
                contentWidth
            )
            : [];

        const titleHeight =
            titleLines.length *
            MuseumInfo.TITLE_LINE_HEIGHT;

        const bodyHeight =
            bodyLines.length *
            MuseumInfo.BODY_LINE_HEIGHT;

        const gap = bodyLines.length
            ? MuseumInfo.TITLE_GAP
            : 0;

        const height =
            padding * 2 +
            titleHeight +
            gap +
            bodyHeight;

        const maximum = Math.min(
            MuseumInfo.MAX_TEXTURE_SIZE,
            this.loader.renderer.capabilities.maxTextureSize
        );

        const ratio = Math.min(
            1,
            maximum / Math.max(width, height)
        );

        canvas.width = Math.max(
            1,
            Math.ceil(width * ratio)
        );

        canvas.height = Math.max(
            1,
            Math.ceil(height * ratio)
        );

        context.scale(
            canvas.width / width,
            canvas.height / height
        );

        context.fillStyle = '#ffffff';

        context.beginPath();
        context.roundRect(
            0,
            0,
            width,
            height,
            24
        );
        context.fill();

        context.fillStyle = '#000000';
        context.textAlign = 'left';
        context.textBaseline = 'top';

        let y = padding;

        context.font = titleFont;

        for (const line of titleLines) {
            context.fillText(line, padding, y);

            y += MuseumInfo.TITLE_LINE_HEIGHT;
        }

        y += gap;

        context.font = bodyFont;

        for (const line of bodyLines) {
            context.fillText(line, padding, y);

            y += MuseumInfo.BODY_LINE_HEIGHT;
        }

        const texture = new THREE.CanvasTexture(canvas);

        texture.name = 'MuseumInfoTexture';
        texture.colorSpace = THREE.SRGBColorSpace;

        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;

        texture.generateMipmaps = false;
        texture.needsUpdate = true;

        return {
            texture,
            aspect: width / height
        };
    }

    show(marker, point, camera, id) {
        this.close();

        const {
            texture,
            aspect
        } = this.createTexture(marker);

        const material = new THREE.SpriteMaterial({
            map: texture,

            color: 0xffffff,
            transparent: true,

            depthTest: false,
            depthWrite: false,

            toneMapped: false,
            fog: false
        });

        const sprite = new THREE.Sprite(material);

        sprite.name = 'MuseumInfoPopup';

        sprite.userData.isMuseumInfoPopup = true;

        sprite.renderOrder = 10000;

        camera.getWorldPosition(this.cameraPosition);

        const distance = Math.max(
            this.cameraPosition.distanceTo(point),
            0.05
        );

        let viewHeight;
        let viewWidth;

        if (camera.isPerspectiveCamera) {
            const fov = THREE.MathUtils.degToRad(
                camera.getEffectiveFOV()
            );

            viewHeight = 2 * distance * Math.tan(fov / 2);
            viewWidth = viewHeight * camera.aspect;
        } else if (camera.isOrthographicCamera) {
            viewHeight =
                (camera.top - camera.bottom) / camera.zoom;

            viewWidth =
                (camera.right - camera.left) / camera.zoom;
        } else {
            viewHeight = 1;
            viewWidth = 1;
        }

        const height = Math.min(
            viewHeight * MuseumInfo.SCREEN_FRACTION,
            viewWidth * MuseumInfo.SCREEN_FRACTION / aspect
        );

        const width = height * aspect;

        sprite.scale.set(width, height, 1);

        this.loader.scene.updateWorldMatrix(true, false);

        sprite.position.copy(
            this.loader.scene.worldToLocal(point.clone())
        );

        this.loader.scene.add(sprite);

        this.sprite = sprite;
        this.currentMarker = id;

        return sprite;
    }

    close() {
        if (!this.sprite) return;

        this.sprite.removeFromParent();

        this.sprite.material.map?.dispose();
        this.sprite.material.dispose();

        this.sprite = null;
        this.currentMarker = null;
    }

    dispose() {
        this.close();
    }
}
`);
    }

    static updateLoader() {
        const path = 'player/src/loader.js';

        this.patch(
            path,
            "import { MuseumLightmaps } from './lightmap.js';",
            "import { MuseumLightmaps } from './lightmap.js';\n" +
            "import { MuseumContent } from './content.js';\n" +
            "import { MuseumInfo } from './info.js';"
        );

        this.patch(
            path,
            '        this.loader = new GLTFLoader();',
            String.raw`
        this.loader = new GLTFLoader();

        this.content = new MuseumContent(this, options);
        this.info = new MuseumInfo(this);
        this.artworks = [];`
        );

        this.patch(
            path,
            '        const materials = new Set();\n\n' +
            '        gltf.scene.traverse',
            String.raw`
        const content = this.content.collect(gltf.scene);

        const assetsBase = this.content.getAssetsBase(url);

        // Configure the SVG texture before replacing the
        // original materials with lightmapped materials.
        await this.content.applyTemplates(
            gltf.scene,
            content,
            assetsBase
        );

        const materials = new Set();

        gltf.scene.traverse`
        );

        this.patch(
            path,
            '        if (glassMaterials.some((material) => material.isMeshStandardMaterial)) {',
            String.raw`
        if (
            content.artworks.length ||
            glassMaterials.some(
                material => material.isMeshStandardMaterial
            )
        ) {`
        );

        this.patch(
            path,
            '        this.addLightGlows(this.model);',
            String.raw`
        this.addLightGlows(this.model);

        // External artworks are loaded after the museum-specific
        // material and glow configuration.
        this.artworks = await this.content.loadArtworks(
            this.model,
            content.artworks,
            assetsBase,
            this.environment
        );

        this.model.updateMatrixWorld(true);`
        );

        this.patch(
            path,
            '    disposeModel() {\n' +
            '        if (!this.model) return;',
            String.raw`
    disposeModel() {
        this.info.close();
        this.artworks = [];

        if (!this.model) return;`
        );

        this.replaceSection(
            path,
            '        const geometries = new Set();\n' +
            '        const materials = new Set();\n' +
            '        const textures = new Set();',
            '        this.model = null;\n    }',
            String.raw`
        const geometries = new Set();
        const materials = new Set();
        const textures = new Set();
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

`
        );
    }

    static updateVisibility() {
        const path = 'player/src/visibility.js';

        this.patch(
            path,
            '        this.model.traverseVisible((node) => {\n' +
            '            if (node.isInstancedMesh) {',
            String.raw`
        this.model.traverseVisible((node) => {
            if (this.isExternalArtwork(node)) return;

            if (node.isInstancedMesh) {`
        );

        this.patch(
            path,
            '    isolateInstanceAttributes(mesh) {',
            String.raw`
    isExternalArtwork(node) {
        let parent = node;

        while (parent) {
            if (parent.userData.isMuseumArtworkGroup) {
                return true;
            }

            parent = parent.parent;
        }

        return false;
    }

    isolateInstanceAttributes(mesh) {`
        );
    }

    static updatePlayerHTML() {
        const path = 'player/index.html';

        this.patch(
            path,
            '    </style>',
            String.raw`

        #reticle {
            position: fixed;
            left: 50%;
            top: 50%;
            z-index: 10;

            width: 6px;
            height: 6px;

            transform: translate(-50%, -50%);

            background: #fff;
            border: 1px solid #000;
            border-radius: 50%;

            pointer-events: none;
            user-select: none;
        }

        #reticle[hidden] {
            display: none;
        }
    </style>`
        );

        this.patch(
            path,
            '    <canvas id="scene"></canvas>',
            '    <canvas id="scene"></canvas>\n' +
            '    <div id="reticle" aria-hidden="true" hidden></div>'
        );
    }

    static updatePlayerApp() {
        const path = 'player/app.js';

        this.patch(
            path,
            "        this.status = document.getElementById('status');",
            "        this.status = document.getElementById('status');\n" +
            "        this.reticle = document.getElementById('reticle');\n" +
            '        this.lookTravel = 0;'
        );

        this.patch(
            path,
            "                environmentUrl: './environment.hdr'",
            "                environmentUrl: './environment.hdr',\n" +
            "                assetsUrl: './assets/',\n" +
            '                templateResolution: 4096'
        );

        this.patch(
            path,
            '        this.overlay.hidden = true;',
            '        this.overlay.hidden = true;\n' +
            '        this.reticle.hidden = false;'
        );

        this.patch(
            path,
            '        this.active = false;\n\n' +
            '        this.resetInputs();',
            String.raw`
        this.active = false;

        this.reticle.hidden = true;
        this.loader.info.close();

        this.resetInputs();`
        );

        this.patch(
            path,
            '            this.lookPointerId = event.pointerId;',
            '            this.lookPointerId = event.pointerId;\n' +
            '            this.lookTravel = 0;'
        );

        this.patch(
            path,
            '            const deltaY = event.clientY - this.lookY;',
            String.raw`
            const deltaY = event.clientY - this.lookY;

            this.lookTravel += Math.hypot(
                deltaX,
                deltaY
            );`
        );

        this.replaceSection(
            path,
            '        const releaseLook = (event) => {',
            "        this.canvas.addEventListener(\n" +
            "            'pointerup',\n" +
            '            releaseLook',
            String.raw`
        const releaseLook = event => {
            if (event.pointerId !== this.lookPointerId) {
                return;
            }

            const distance = Math.hypot(
                event.clientX - this.lookX,
                event.clientY - this.lookY
            );

            const tap =
                event.type === 'pointerup' &&
                this.active &&
                this.lookTravel + distance <= 8;

            this.lookPointerId = null;
            this.lookTravel = 0;

            if (tap) {
                this.interact();
            }
        };

`
        );

        this.patch(
            path,
            '    attachEvents() {',
            String.raw`
    interact() {
        if (!this.loaded || !this.active) return;

        this.loader.info.interact(this.camera);
    }

    attachEvents() {
        this.canvas.addEventListener('click', event => {
            if (
                this.isMobile ||
                !this.active ||
                !this.controls.isLocked ||
                event.button !== 0
            ) {
                return;
            }

            this.interact();
        });
`
        );
    }

    static updateWorkflow() {
        this.patch(
            '.github/workflows/pages.yml',
            '          cp -r player/js dist/player/',
            '          cp -r player/js dist/player/\n' +
            '          mkdir -p dist/player/assets\n' +
            '          cp -R player/assets/. dist/player/assets/'
        );
    }

    static validate() {
        for (const [path, content] of this.files) {
            if (!path.endsWith('.js')) continue;

            const result = spawnSync(
                process.execPath,
                ['--input-type=module', '--check'],
                {
                    input: content,
                    encoding: 'utf8'
                }
            );

            if (result.error) {
                throw result.error;
            }

            if (result.status !== 0) {
                throw new Error(
                    path + ':\n' + result.stderr
                );
            }

            console.info('[Validated] ' + path);
        }
    }

    static run() {
        const requiredFiles = [
            'editor/style.css',
            'player/src/loader.js',
            'player/src/lightmap.js',
            'player/src/visibility.js',
            'player/index.html',
            'player/app.js',
            'package.json',
            '.github/workflows/pages.yml',
            'player/assets'
        ];

        for (const path of requiredFiles) {
            if (!existsSync(resolve(this.directory, path))) {
                throw new Error(
                    'Missing source: ' + path
                );
            }
        }

        const newFiles = [
            'player/src/content.js',
            'player/src/info.js'
        ];

        for (const path of newFiles) {
            if (existsSync(resolve(this.directory, path))) {
                throw new Error(
                    'Destination already exists: ' + path
                );
            }
        }

        this.updateEditorCSS();

        this.createContent();
        this.createInfo();

        this.updateLoader();
        this.updateVisibility();

        this.updatePlayerHTML();
        this.updatePlayerApp();

        this.updateWorkflow();

        // Validate every generated source before writing files.
        this.validate();

        for (const [path, content] of this.files) {
            writeFileSync(
                resolve(this.directory, path),
                content,
                'utf8'
            );

            console.info('[Updated] ' + path);
        }

        console.info('[Migration] Project successfully updated');
        console.info('[Migration] Run npm run build:player');
    }
}

ProjectMigration.run();