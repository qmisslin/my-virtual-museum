import {
    readFileSync,
    writeFileSync,
    existsSync,
    readdirSync,
    renameSync
} from 'node:fs';

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

class ProjectMigration {
    static directory = fileURLToPath(new URL('./', import.meta.url));

    static files = new Map();
    static moves = [];

    static read(path) {
        return this.files.get(path) ??
            readFileSync(resolve(this.directory, path), 'utf8')
                .replaceAll('\r\n', '\n');
    }

    static stage(path, content) {
        this.files.set(path, content.trim() + '\n');
    }

    static patch(path, pattern, replacement, expected = 1) {
        const source = this.read(path);
        const count = source.split(pattern).length - 1;

        if (count !== expected) {
            throw new Error(
                path + ': expected ' + expected +
                ' occurrences, found ' + count +
                ': ' + pattern
            );
        }

        this.stage(
            path,
            source.replaceAll(pattern, () => replacement)
        );
    }

    static updateTemplateAtlas() {
        const path = 'editor/template-atlas.js';

        this.patch(
            path,
            '    static PADDING_RATIO = 0.003;',
            '    static PADDING_RATIO = 0.003;\n' +
            '    static INFO_SIZE = 2;'
        );

        this.patch(
            path,
            '            ...MarkerGeometry.measure(marker)',
            String.raw`
            ...(marker.type === 'info'
                ? {
                    width: this.INFO_SIZE,
                    height: this.INFO_SIZE
                }
                : MarkerGeometry.measure(marker)
            )`
        );

        this.patch(
            path,
            "'data-template-name': marker.name",
            "'data-template-name': marker.name,\n" +
            "                'data-marker-type': marker.type"
        );
    }

    static updateMarkers() {
        const path = 'editor/markers.js';

        this.patch(
            path,
            "            marker.description = previous?.description ?? '';\n\n",
            ''
        );

        this.patch(
            path,
            "rename(marker, name, description = '')",
            'rename(marker, name)'
        );

        this.patch(
            path,
            '        marker.description = description;\n',
            ''
        );

        this.patch(
            path,
            '            record.description = marker.description;\n',
            ''
        );

        this.patch(
            path,
            String.raw`        if (marker.type === 'template') {
            const rectangle = atlas?.get(marker.id);

            if (rectangle) {
                record.atlas = {
                    x: rectangle.x,
                    y: rectangle.y,
                    width: rectangle.width,
                    height: rectangle.height
                };
            }
        }`,
            String.raw`        const rectangle = atlas?.get(marker.id);

        if (rectangle) {
            record.atlas = {
                x: rectangle.x,
                y: rectangle.y,
                width: rectangle.width,
                height: rectangle.height
            };
        }`
        );
    }

    static updateMarkerDialog() {
        const path = 'editor/marker-dialog.js';

        this.patch(
            path,
            "        this.description = document.getElementById('marker-description');\n",
            ''
        );

        this.patch(
            path,
            '        this.description.value = marker.description;\n',
            ''
        );

        this.patch(
            path,
            String.raw`            this.editor.markers.rename(
                marker,
                name,
                marker.type === 'info' ? this.description.value : ''
            );`,
            '            this.editor.markers.rename(marker, name);'
        );

        this.patch(
            path,
            "'button, input, textarea'",
            "'button, input'"
        );
    }

    static updateEditorHTML() {
        this.patch(
            'editor/index.html',
            String.raw`                    <label for="marker-description">Description</label>
                    <textarea id="marker-description" rows="6"></textarea>

`,
            ''
        );
    }

    static updateEditorCSS() {
        const path = 'editor/style.css';

        this.patch(
            path,
            '#marker-dialog input[type="text"],\n#marker-dialog textarea {',
            '#marker-dialog input[type="text"] {'
        );

        this.patch(
            path,
            String.raw`#marker-dialog textarea {
    resize: vertical;
    min-height: 90px;
}

`,
            ''
        );
    }

    static updateEditorIO() {
        const path = 'editor/io.js';

        this.patch(
            path,
            'version: 4,',
            'version: 5,'
        );

        this.patch(
            path,
            "this.editor.markers.list('template')",
            'this.editor.markers.list()',
            2
        );

        this.patch(
            path,
            'No templates in the scene',
            'No templates or info markers in the scene'
        );

        this.patch(
            path,
            "markers.length + ' templates exported'",
            "markers.length + ' atlas regions exported'"
        );
    }

    static updateContent() {
        const path = 'player/src/content.js';

        // All museum resources now share the GLB directory.

        this.patch(
            path,
            "base = new URL('./assets/', model);",
            "base = new URL('./', model);"
        );

        // Keep info markers available even when no artwork is attached.

        this.patch(
            path,
            '            templates,\n            artworks',
            String.raw`            templates,
            infos: [...infos.values()],
            artworks,
            atlasTexture: null`
        );

        // Load the shared atlas for templates and information panels.

        this.patch(
            path,
            '        if (!content.templates.length) return 0;',
            String.raw`        const hasInfoAtlas = content.infos.some(
            marker => marker.atlas
        );

        if (!content.templates.length && !hasInfoAtlas) {
            return 0;
        }`
        );

        // Keep the texture alive even for museums containing only infos.

        this.patch(
            path,
            String.raw`        if (!count) {
            texture.dispose();
        }`,
            '        content.atlasTexture = texture;'
        );

        // Descriptions are no longer part of the artwork metadata.

        this.patch(
            path,
            "            description: entry.marker.description ?? '',\n",
            ''
        );
    }

    static updateLoader() {
        const path = 'player/src/loader.js';

        this.patch(
            path,
            "static ENVIRONMENT_URL = new URL('../environment.hdr', import.meta.url).href;",
            "static ENVIRONMENT_URL = new URL('../assets/environment.hdr', import.meta.url).href;"
        );

        this.patch(
            path,
            String.raw`        this.environmentUrl =
            options.environmentUrl ??
            MuseumLoader.ENVIRONMENT_URL;`,
            '        this.environmentUrl = options.environmentUrl ?? null;'
        );

        this.patch(
            path,
            '        this.model = null;\n        this.environment = null;',
            '        this.model = null;\n' +
            '        this.environment = null;\n' +
            '        this.templateTexture = null;'
        );

        this.patch(
            path,
            '    async loadEnvironment() {',
            String.raw`    async loadEnvironment(
        url = this.environmentUrl ?? MuseumLoader.ENVIRONMENT_URL
    ) {`
        );

        this.patch(
            path,
            String.raw`        this.environment = await new HDRLoader().loadAsync(
            this.environmentUrl
        );`,
            '        this.environment = await new HDRLoader().loadAsync(url);'
        );

        this.patch(
            path,
            '            await this.loadEnvironment();',
            String.raw`            await this.loadEnvironment(
                this.environmentUrl ??
                this.content.getAssetUrl(
                    'environment.hdr',
                    assetsBase
                )
            );`
        );

        // Store the shared texture after disposing the previous museum.

        this.patch(
            path,
            '        this.model = gltf.scene;',
            '        this.model = gltf.scene;\n' +
            '        this.templateTexture = content.atlasTexture;'
        );

        // Close the popup immediately before releasing its atlas.

        this.patch(
            path,
            '        this.info.close();',
            '        this.info.dispose();'
        );

        this.patch(
            path,
            '        const textures = new Set();',
            String.raw`        const textures = new Set();

        if (this.templateTexture) {
            textures.add(this.templateTexture);
        }`
        );

        this.patch(
            path,
            '        this.model = null;\n    }',
            '        this.templateTexture = null;\n' +
            '        this.model = null;\n' +
            '    }'
        );
    }

    static createInfo() {
        this.stage('player/src/info.js', String.raw`
import * as THREE from 'three';

export class MuseumInfo {
    static FADE_DURATION = 0.25;
    static SCREEN_FRACTION = 0.7;
    static RENDER_ORDER = 10000;

    constructor(loader) {
        this.loader = loader;

        this.raycaster = new THREE.Raycaster();
        this.center = new THREE.Vector2();

        this.cameraPosition = new THREE.Vector3();

        this.sprite = null;
        this.currentMarker = null;

        this.opacity = 0;
        this.targetOpacity = 0;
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

            // Opaque surfaces block hidden info markers.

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
            if (this.targetOpacity === 0) {
                this.targetOpacity = 1;
            } else {
                this.close();
            }

            return hit.marker;
        }

        const sprite = this.show(
            hit.marker,
            hit.point,
            camera,
            id
        );

        return sprite ? hit.marker : null;
    }

    validateRegion(region) {
        if (!region) return false;

        const {
            x,
            y,
            width,
            height
        } = region;

        const epsilon = 0.000001;

        return (
            [x, y, width, height].every(Number.isFinite) &&
            x >= 0 &&
            y >= 0 &&
            width > 0 &&
            height > 0 &&
            x + width <= 1 + epsilon &&
            y + height <= 1 + epsilon
        );
    }

    createRegionTexture(marker) {
        const atlas = this.loader.templateTexture;
        const region = marker.atlas;

        if (!atlas) {
            console.warn(
                '[Museum] Missing shared SVG atlas'
            );

            return null;
        }

        if (!this.validateRegion(region)) {
            console.warn(
                '[Museum] Missing or invalid info atlas region:',
                marker.name
            );

            return null;
        }

        // Share the original texture source without rasterizing again.

        const texture = atlas.clone();

        texture.name =
            'MuseumInfoRegion-' + marker.name;

        texture.channel = 0;
        texture.flipY = false;

        // Sprite UV coordinates start at the bottom-left.
        // The SVG atlas coordinates start at the top-left.

        texture.offset.set(
            region.x,
            region.y + region.height
        );

        texture.repeat.set(
            region.width,
            -region.height
        );

        texture.center.set(0, 0);
        texture.rotation = 0;

        texture.updateMatrix();

        return texture;
    }

    getPanelSize(camera, point, aspect) {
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

            viewHeight =
                2 * distance * Math.tan(fov / 2);

            viewWidth =
                viewHeight * camera.aspect;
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

        return {
            width: height * aspect,
            height
        };
    }

    show(marker, point, camera, id) {
        const texture = this.createRegionTexture(marker);

        if (!texture) {
            this.close();
            return null;
        }

        this.close(true);

        const material = new THREE.SpriteMaterial({
            map: texture,

            color: 0xffffff,
            opacity: 0,

            transparent: true,
            blending: THREE.NormalBlending,

            depthTest: false,
            depthWrite: false,

            toneMapped: false,
            fog: false
        });

        const sprite = new THREE.Sprite(material);

        sprite.name =
            'MuseumInfoPopup-' + marker.name;

        sprite.userData.isMuseumInfoPopup = true;

        sprite.renderOrder = MuseumInfo.RENDER_ORDER;

        const region = marker.atlas;
        const image = texture.image;

        const aspect =
            (region.width * image.width) /
            (region.height * image.height);

        const size = this.getPanelSize(
            camera,
            point,
            aspect
        );

        sprite.scale.set(
            size.width,
            size.height,
            1
        );

        this.loader.scene.updateWorldMatrix(true, false);

        sprite.position.copy(
            this.loader.scene.worldToLocal(point.clone())
        );

        this.loader.scene.add(sprite);

        this.sprite = sprite;
        this.currentMarker = id;

        this.opacity = 0;
        this.targetOpacity = 1;

        return sprite;
    }

    update(delta) {
        if (!this.sprite) return;

        if (this.opacity === this.targetOpacity) {
            return;
        }

        const duration = Math.max(
            MuseumInfo.FADE_DURATION,
            0.001
        );

        const step =
            Math.max(0, Math.min(delta, 0.1)) /
            duration;

        if (this.targetOpacity > this.opacity) {
            this.opacity = Math.min(
                this.targetOpacity,
                this.opacity + step
            );
        } else {
            this.opacity = Math.max(
                this.targetOpacity,
                this.opacity - step
            );
        }

        this.sprite.material.opacity = this.opacity;

        if (
            this.opacity === 0 &&
            this.targetOpacity === 0
        ) {
            this.destroySprite();
        }
    }

    close(immediate = false) {
        this.targetOpacity = 0;

        if (immediate) {
            this.destroySprite();
        }
    }

    destroySprite() {
        if (this.sprite) {
            this.sprite.removeFromParent();

            // Dispose the region texture, not the shared atlas.

            this.sprite.material.map?.dispose();
            this.sprite.material.dispose();
        }

        this.sprite = null;
        this.currentMarker = null;

        this.opacity = 0;
        this.targetOpacity = 0;
    }

    dispose() {
        this.close(true);
    }
}
`);
    }

    static updatePlayerApp() {
        const path = 'player/app.js';

        this.patch(
            path,
            "environmentUrl: './environment.hdr'",
            "environmentUrl: './assets/environment.hdr'"
        );

        this.patch(
            path,
            "this.loader.load('./museum.glb'",
            "this.loader.load('./assets/museum.glb'"
        );

        this.patch(
            path,
            '            this.update(delta);',
            '            this.update(delta);\n\n' +
            '            this.loader.info.update(delta);'
        );

        // Pausing closes the panel without an animation.

        this.patch(
            path,
            '        this.loader.info.close();',
            '        this.loader.info.close(true);'
        );
    }

    static updateInspector() {
        this.patch(
            'player/inspect.html',
            "fetch('./museum.glb'",
            "fetch('./assets/museum.glb'"
        );
    }

    static updateWorkflow() {
        this.patch(
            '.github/workflows/pages.yml',
            String.raw`          cp player/environment.hdr dist/player/
          cp player/museum.glb dist/player/
`,
            ''
        );
    }

    static updateREADME() {
        const path = 'README.md';

        this.patch(
            path,
            '- Export des instances via l\'extension `EXT_mesh_gpu_instancing`.',
            String.raw`- Export des instances via l'extension ` + '`EXT_mesh_gpu_instancing`' + String.raw`.
- Atlas SVG commun aux templates et aux panneaux d'information.
- Importation et positionnement d'œuvres GLB externes.`
        );

        this.patch(
            path,
            '- Navigation à la première personne sur ordinateur et mobile.',
            String.raw`- Navigation à la première personne sur ordinateur et mobile.
- Chargement automatique des œuvres externes.
- Rasterisation haute définition de l'atlas SVG.
- Panneaux d'information 3D transparents avec apparition progressive.`
        );

        this.patch(
            path,
            String.raw`│   ├── environment.hdr
│   └── museum.glb`,
            String.raw`│   └── assets/
│       ├── environment.hdr
│       ├── museum.glb
│       ├── museum-src.glb
│       ├── template.svg
│       └── ...`
        );

        this.patch(
            path,
            'Compiler l\'ensemble du projet :',
            'Compiler les bibliothèques du player :'
        );

        this.patch(
            path,
            "Compiler uniquement l'éditeur :\n\n" +
            '```bash\n' +
            'npm run build:editor\n' +
            '```\n\n',
            "L'éditeur utilise directement ses sources ES Modules, sans compilation.\n\n"
        );

        this.patch(
            path,
            "environmentUrl: './environment.hdr'",
            "environmentUrl: './assets/environment.hdr',\n" +
            "    assetsUrl: './assets/'"
        );

        this.patch(
            path,
            "loader.load('./museum.glb')",
            "loader.load('./assets/museum.glb')"
        );

        this.patch(
            path,
            String.raw`renderer.setAnimationLoop(() => {
    visibility.update(camera, renderer);
    renderer.render(scene, camera);
});`,
            String.raw`let previousTime = null;

renderer.setAnimationLoop(time => {
    const delta = previousTime === null
        ? 0
        : (time - previousTime) / 1000;

    previousTime = time;

    loader.info.update(delta);
    visibility.update(camera, renderer);

    renderer.render(scene, camera);
});`
        );

        this.patch(
            path,
            '### Libération des ressources',
            String.raw`### Panneaux d'information

Les templates et les infos partagent une texture générée à partir de ` +
            '`assets/template.svg`' +
            String.raw`.

Les panneaux d'information utilisent chacun une région de cet atlas. Ils sont affichés en 3D face à la caméra, sans arrière-plan ajouté.

` +
            '```javascript\n' +
            "renderer.domElement.addEventListener('click', () => {\n" +
            '    loader.info.interact(camera);\n' +
            '});\n' +
            '```\n\n' +
            "La méthode `loader.info.update(delta)` doit être appelée dans la boucle de rendu pour gérer les transitions d'opacité.\n\n" +
            '### Libération des ressources'
        );

        this.patch(
            path,
            '| Souris | Regarder autour de soi |',
            '| Souris | Regarder autour de soi |\n' +
            '| Clic gauche | Ouvrir ou fermer un panneau info |'
        );

        this.patch(
            path,
            '| Glissement tactile | Orientation de la caméra |',
            '| Glissement tactile | Orientation de la caméra |\n' +
            '| Tap | Ouvrir ou fermer un panneau info |'
        );
    }

    static prepareResourceMoves() {
        const player = resolve(
            this.directory,
            'player'
        );

        const assets = resolve(
            player,
            'assets'
        );

        if (!existsSync(assets)) {
            throw new Error('Missing player/assets directory');
        }

        const files = readdirSync(player, {
            withFileTypes: true
        });

        for (const file of files) {
            if (!file.isFile()) continue;

            if (!/\.(glb|hdr)$/i.test(file.name)) {
                continue;
            }

            const source = resolve(
                player,
                file.name
            );

            const destination = resolve(
                assets,
                file.name
            );

            if (existsSync(destination)) {
                throw new Error(
                    'Destination already exists: ' +
                    destination
                );
            }

            this.moves.push({
                source,
                destination,
                name: file.name
            });
        }

        for (const name of [
            'museum.glb',
            'environment.hdr'
        ]) {
            const source = resolve(player, name);
            const destination = resolve(assets, name);

            if (
                !existsSync(source) &&
                !existsSync(destination)
            ) {
                throw new Error(
                    'Missing player resource: ' + name
                );
            }
        }
    }

    static moveResources() {
        for (const move of this.moves) {
            renameSync(
                move.source,
                move.destination
            );

            console.info(
                '[Moved] player/' +
                move.name +
                ' -> player/assets/' +
                move.name
            );
        }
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
            'editor/template-atlas.js',
            'editor/markers.js',
            'editor/marker-dialog.js',
            'editor/index.html',
            'editor/style.css',
            'editor/io.js',
            'player/src/content.js',
            'player/src/info.js',
            'player/src/loader.js',
            'player/app.js',
            'player/inspect.html',
            '.github/workflows/pages.yml',
            'README.md'
        ];

        for (const path of requiredFiles) {
            if (!existsSync(resolve(this.directory, path))) {
                throw new Error('Missing source: ' + path);
            }
        }

        if (
            this.read('editor/template-atlas.js')
                .includes('static INFO_SIZE')
        ) {
            throw new Error('Migration already applied');
        }

        // Prepare all changes before writing any file.

        this.updateTemplateAtlas();
        this.updateMarkers();
        this.updateMarkerDialog();
        this.updateEditorHTML();
        this.updateEditorCSS();
        this.updateEditorIO();

        this.updateContent();
        this.updateLoader();
        this.createInfo();

        this.updatePlayerApp();
        this.updateInspector();
        this.updateWorkflow();
        this.updateREADME();

        this.prepareResourceMoves();
        this.validate();

        // Write the validated source files.

        for (const [path, content] of this.files) {
            writeFileSync(
                resolve(this.directory, path),
                content,
                'utf8'
            );

            console.info('[Updated] ' + path);
        }

        this.moveResources();

        console.info('[Migration] Project successfully updated');
        console.info('[Migration] Run npm run build:player');
        console.info('[Migration] Export museum.glb and template.svg again');
    }
}

ProjectMigration.run();