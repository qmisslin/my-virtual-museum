import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

class EditorMigration {
    static directory = fileURLToPath(new URL('./editor/', import.meta.url));

    static files = new Map();

    static read(name) {
        return readFileSync(this.directory + name, 'utf8').replaceAll('\r\n', '\n');
    }

    static stage(name, content) {
        this.files.set(name, content.trim() + '\n');
    }

    static replace(source, search, replacement) {
        if (!source.includes(search)) {
            throw new Error('Missing source pattern: ' + search);
        }

        return source.replace(search, () => replacement);
    }

    static section(source, start, end) {
        const first = source.indexOf(start);
        const last = source.indexOf(end, first + start.length);

        if (first === -1 || last === -1) {
            throw new Error('Unable to extract section: ' + start);
        }

        return source.slice(first, last);
    }

    static indent(source) {
        return source.trim().split('\n').map(line =>
            line ? '    ' + line : ''
        ).join('\n');
    }

    static refactorGlass() {
        let source = this.read('glass.js');

        source = source.slice(source.indexOf('export function'));

        source = source.replaceAll(
            'export function ',
            'static '
        );

        source = source.replace(
            /\benvironment\b/g,
            'GlassMaterial.environment'
        );

        source = source.replace(
            'const type = getGlassType(material);',
            'const type = this.getGlassType(material);'
        );

        source = source.replace(
            'material.envMap = getGlassEnvironment();',
            'material.envMap = this.getGlassEnvironment();'
        );

        this.stage('glass.js',
            "import * as THREE from 'three';\n\n" +
            'export class GlassMaterial {\n' +
            '    static environment = null;\n\n' +
            this.indent(source) +
            '\n}'
        );

        let assets = this.read('assets.js');

        assets = this.replace(
            assets,
            "import { configureGlassMaterial } from './glass.js';",
            "import { GlassMaterial } from './glass.js';"
        );

        assets = assets.replaceAll(
            'configureGlassMaterial(',
            'GlassMaterial.configureGlassMaterial('
        );

        this.stage('assets.js', assets);
    }

    static refactorLightmap() {
        const source = this.read('lightmap.js');

        const allocator = this.section(
            source,
            'export class LightmapAllocator',
            'export class LightmapRenderer'
        );

        this.stage(
            'lightmap-allocator.js',
            allocator
        );

        let renderer = this.section(
            source,
            'export class LightmapRenderer',
            'function crc32'
        );

        renderer = renderer.replaceAll(
            'encodeGrayscalePNG(',
            'GrayscalePNG.encode('
        );

        this.stage('lightmap.js',
            "import * as THREE from 'three';\n" +
            "import { AtlasRenderer } from './render.js';\n" +
            "import { AmbientOcclusionBaker } from './ao.js';\n" +
            "import { GrayscalePNG } from './grayscale-png.js';\n\n" +
            renderer
        );

        let png = this.section(
            source,
            'function crc32',
            'async function writeLightmapTexture'
        );

        png = png.replace(
            /\b(crc32|createPNGChunk|paethPredictor)\(/g,
            'GrayscalePNG.$1('
        );

        png = png.replace(
            /^function GrayscalePNG\./gm,
            'static '
        );

        png = png.replace(
            'export async function encodeGrayscalePNG',
            'static async encode'
        );

        this.stage('grayscale-png.js',
            'export class GrayscalePNG {\n' +
            this.indent(png) +
            '\n}'
        );

        let exporter = source.slice(
            source.indexOf('async function writeLightmapTexture')
        );

        exporter = exporter.replaceAll(
            'encodeGrayscalePNG(',
            'GrayscalePNG.encode('
        );

        exporter = exporter.replaceAll(
            'writeLightmapTexture(',
            'MuseumExporter.writeLightmapTexture('
        );

        exporter = exporter.replace(
            'async function MuseumExporter.writeLightmapTexture',
            'static async writeLightmapTexture'
        );

        exporter = exporter.replace(
            'export function createMuseumExporter',
            'static create'
        );

        exporter = exporter.replaceAll(
            'LIGHTMAP_EXTENSION',
            'MuseumExporter.EXTENSION'
        );

        this.stage('exporter.js',
            "import * as THREE from 'three';\n" +
            "import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';\n" +
            "import { LightmapRenderer } from './lightmap.js';\n" +
            "import { GrayscalePNG } from './grayscale-png.js';\n\n" +
            'export class MuseumExporter {\n' +
            "    static EXTENSION = 'EXT_museum_lightmap';\n\n" +
            this.indent(exporter) +
            '\n}'
        );
    }

    static refactorIO() {
        const source = this.read('io.js');

        const constants = this.section(
            source,
            '    static ATLAS_SIZE',
            '    constructor('
        );

        let geometry = this.section(
            source,
            '    isGlowMaterial(',
            '    createRegularMesh('
        );

        geometry = geometry.replaceAll(
            'MuseumIO.',
            'MuseumGeometry.'
        );

        geometry = geometry.replaceAll(
            'getGlassType(',
            'GlassMaterial.getGlassType('
        );

        geometry = this.replace(
            geometry,
            'const materials = Array.isArray(node.material)\n' +
            '                ? node.material\n' +
            '                : [node.material];',
            'const original = this.editor.filters.getMaterial(node);\n' +
            '            const materials = Array.isArray(original)\n' +
            '                ? original\n' +
            '                : [original];'
        );

        geometry = this.replace(
            geometry,
            'const ranges = Array.isArray(node.material)',
            'const ranges = Array.isArray(original)'
        );

        this.stage('geometry.js',
            "import * as THREE from 'three';\n" +
            "import { LightmapBaker } from 'three-gpu-baker';\n" +
            "import { GlassMaterial } from './glass.js';\n\n" +
            'export class MuseumGeometry {\n' +
            constants +
            '    constructor(editor, report) {\n' +
            '        this.editor = editor;\n' +
            '        this.report = report;\n' +
            '    }\n\n' +
            geometry +
            '}'
        );

        let output = this.section(
            source,
            '    createRegularMesh(',
            '    createCache('
        );

        output = output.replaceAll(
            'this.canInstance(',
            'this.geometry.canInstance('
        );

        output = output.replace(
            'buildOutput(cache, placements)',
            'buildOutput(cache, placements, manifest)'
        );

        output = output.replace(
            'output.userData.museum = this.manifest();',
            'output.userData.museum = manifest;'
        );

        this.stage('output.js',
            "import * as THREE from 'three';\n\n" +
            'export class MuseumOutput {\n' +
            '    constructor(geometry) {\n' +
            '        this.geometry = geometry;\n' +
            '    }\n\n' +
            output +
            '}'
        );

        let io = this.section(
            source,
            'export class MuseumIO',
            '    isGlowMaterial('
        ) + source.slice(
            source.indexOf('    createCache(')
        );

        io = this.replace(io, constants, '');

        io = this.replace(
            io,
            'this.atlasRenderer = new LightmapRenderer(editor);',
            'this.atlasRenderer = new LightmapRenderer(editor);\n' +
            '        this.geometry = new MuseumGeometry(editor, report);\n' +
            '        this.output = new MuseumOutput(this.geometry);'
        );

        io = io.replaceAll(
            'MuseumIO.',
            'MuseumGeometry.'
        );

        io = io.replaceAll(
            'this.buildModule(',
            'this.geometry.buildModule('
        );

        io = this.replace(
            io,
            'cache.output = this.buildOutput(\n' +
            '                cache,\n' +
            '                placements\n' +
            '            );',
            'cache.output = this.output.buildOutput(\n' +
            '                cache,\n' +
            '                placements,\n' +
            '                this.manifest()\n' +
            '            );'
        );

        io = io.replaceAll(
            'createMuseumExporter(',
            'MuseumExporter.create('
        );

        io = io.replaceAll(
            'this.editor.setSelection([])',
            'this.editor.setSelection(null)'
        );

        this.stage('io.js',
            "import * as THREE from 'three';\n" +
            "import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\n" +
            "import { TextureCompressor } from './texture-compressor.js';\n" +
            "import { LightmapRenderer } from './lightmap.js';\n" +
            "import { LightmapAllocator } from './lightmap-allocator.js';\n" +
            "import { MuseumExporter } from './exporter.js';\n" +
            "import { MuseumGeometry } from './geometry.js';\n" +
            "import { MuseumOutput } from './output.js';\n\n" +
            io
        );
    }

    static refactorBaking() {
        let render = this.read('render.js');

        render = render.replaceAll(
            '!node.castShadow',
            '!this.editor.filters.getCastShadow(node)'
        );

        render = this.replace(
            render,
            'const material = Array.isArray(node.material)',
            'const original = this.editor.filters.getMaterial(node);\n\n' +
            '                const material = Array.isArray(original)'
        );

        render = render.replace(
            'node.material.map((entry)',
            'original.map((entry)'
        );

        render = render.replace(
            'canCastShadow(node.material)',
            'canCastShadow(original)'
        );

        render = render.replace(
            '? node.material\n',
            '? original\n'
        );

        this.stage('render.js', render);

        let ao = this.read('ao.js');

        ao = this.replace(
            ao,
            'const ranges = Array.isArray(node.material)',
            'const original = editor.filters.getMaterial(node);\n\n' +
            '                const ranges = Array.isArray(original)'
        );

        ao = ao.replace(
            'node.material[group.materialIndex]',
            'original[group.materialIndex]'
        );

        ao = ao.replace(
            'this.isOccluder(node.material)',
            'this.isOccluder(original)'
        );

        this.stage('ao.js', ao);
    }

    static refactorLibrary() {
        const app = this.read('app.js');

        let methods = app.slice(
            app.indexOf('    renderCategories() {'),
            app.lastIndexOf('\n}\n')
        );

        methods = methods.replace(
            'if (this.thumbnails.has(id)) return this.thumbnails.get(id);',
            'const key = id + ":" + this.rotation;\n' +
            '        if (this.thumbnails.has(key)) return this.thumbnails.get(key);'
        );

        methods = methods.replace(
            'const root = this.assets.instantiate(id);',
            'const root = this.assets.instantiate(id);\n' +
            '        root.rotation.y = this.rotation;\n' +
            '        root.updateMatrixWorld(true);'
        );

        methods = methods.replace(
            'this.thumbnails.set(id, data);',
            'this.thumbnails.set(key, data);'
        );

        this.stage('library.js',
            "import * as THREE from 'three';\n\n" +
            'export class EditorLibrary {\n' +
            '    constructor(editor, assets) {\n' +
            '        this.editor = editor;\n' +
            '        this.assets = assets;\n' +
            '        this.thumbnails = new Map();\n' +
            '        this.activeCategory = null;\n' +
            '        this.rotation = 0;\n' +
            '        this.previewRenderer = null;\n' +
            "        this.categories = document.getElementById('categories');\n" +
            "        this.variations = document.getElementById('variations');\n" +
            "        document.getElementById('library-left').addEventListener('click', () => this.rotate(false));\n" +
            "        document.getElementById('library-right').addEventListener('click', () => this.rotate(true));\n" +
            '        this.renderCategories();\n' +
            '    }\n\n' +
            '    rotate(clockwise) {\n' +
            '        const delta = clockwise ? -Math.PI / 2 : Math.PI / 2;\n' +
            '        this.rotation = THREE.MathUtils.euclideanModulo(this.rotation + delta, Math.PI * 2);\n' +
            '        this.editor.placementRotation = this.rotation;\n' +
            '        this.openCategory(this.activeCategory);\n' +
            '    }\n\n' +
            methods +
            '\n}'
        );
    }

    static createFilters() {
        this.stage('filters.js', String.raw`
export class EditorFilters {
    static OPACITY = 0.2;

    constructor(editor) {
        this.editor = editor;
        this.disabled = new Set();
        this.originals = new Map();

        this.container = document.getElementById('category-filters');

        for (const category of editor.assets.categories.keys()) {
            const button = document.createElement('button');

            button.type = 'button';
            button.textContent = category;
            button.className = 'active';
            button.setAttribute('aria-pressed', 'true');

            button.addEventListener('click', () => {
                const enabled = this.disabled.has(category);

                this.setCategory(category, enabled);

                button.classList.toggle('active', enabled);
                button.setAttribute('aria-pressed', String(enabled));
            });

            this.container.append(button);
        }
    }

    getCategory(root) {
        return root.userData.assetId.split('.')[0];
    }

    isSelectable(root) {
        return root.visible && !this.disabled.has(this.getCategory(root));
    }

    getMaterial(node) {
        return this.originals.get(node)?.material ?? node.material;
    }

    getCastShadow(node) {
        return this.originals.get(node)?.castShadow ?? node.castShadow;
    }

    fadeMaterial(source) {
        const material = source.clone();

        material.transparent = true;
        material.opacity = Math.min(source.opacity, EditorFilters.OPACITY);
        material.depthWrite = false;
        material.needsUpdate = true;

        return material;
    }

    fade(root) {
        root.traverse(node => {
            if (!node.isMesh || this.originals.has(node)) return;

            this.originals.set(node, {
                material: node.material,
                castShadow: node.castShadow
            });

            node.material = Array.isArray(node.material)
                ? node.material.map(material => this.fadeMaterial(material))
                : this.fadeMaterial(node.material);

            node.castShadow = false;
        });
    }

    restore(root) {
        root.traverse(node => {
            const original = this.originals.get(node);

            if (!original) return;

            for (const material of [].concat(node.material)) {
                material.dispose();
            }

            node.material = original.material;
            node.castShadow = original.castShadow;

            this.originals.delete(node);
        });
    }

    apply(root) {
        if (this.isSelectable(root)) {
            this.restore(root);
        } else {
            this.fade(root);
        }
    }

    setCategory(category, enabled) {
        if (enabled) {
            this.disabled.delete(category);
        } else {
            this.disabled.add(category);
        }

        for (const root of this.editor.instances) {
            if (this.getCategory(root) === category) {
                this.apply(root);
            }
        }

        if (this.editor.selected && !this.isSelectable(this.editor.selected)) {
            this.editor.setSelection(null);
        }

        this.editor.selection.hover(null);
    }
}
`);
    }

    static createSelection() {
        this.stage('selection.js', String.raw`
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export class EditorSelection {
    static MAX_LIGHTS = 8;
    static OUTLINE_COLOR = 0xd87920;
    static HOVER_COLOR = 0xffffff;

    constructor(editor) {
        this.editor = editor;
        this.object = null;
        this.dragging = false;

        this.toolbar = document.getElementById('selection-panel');

        this.composer = new EffectComposer(editor.renderer);
        this.composer.addPass(new RenderPass(editor.root, editor.camera));

        this.outline = this.createOutline(EditorSelection.OUTLINE_COLOR, 3);
        this.hoverOutline = this.createOutline(EditorSelection.HOVER_COLOR, 2);

        this.composer.addPass(this.outline);
        this.composer.addPass(this.hoverOutline);
        this.composer.addPass(new OutputPass());

        this.gizmo = new TransformControls(editor.camera, editor.canvas);

        this.gizmo.setMode('translate');
        this.gizmo.setSpace('world');
        this.gizmo.setSize(0.85);
        this.gizmo.showY = false;

        editor.root.add(this.gizmo.getHelper());

        this.gizmo.addEventListener('dragging-changed', event => {
            this.dragging = event.value;

            if (!event.value) {
                editor.edgePointer = null;
            }
        });

        this.gizmo.addEventListener('objectChange', () => {
            if (!this.object) return;

            this.object.position.x = Math.round(this.object.position.x);
            this.object.position.y = 0;
            this.object.position.z = Math.round(this.object.position.z);

            editor.changed();
        });

        document.getElementById('rotate-cw').addEventListener('click', () => this.rotate(true));
        document.getElementById('rotate-ccw').addEventListener('click', () => this.rotate(false));
        document.getElementById('delete-selection').addEventListener('click', () => editor.removeSelection());
    }

    createOutline(color, strength) {
        const pass = new OutlinePass(
            new THREE.Vector2(1, 1),
            this.editor.root,
            this.editor.camera
        );

        pass.visibleEdgeColor.set(color);
        pass.hiddenEdgeColor.set(color);

        pass.downSampleRatio = 1;
        pass.edgeStrength = strength;
        pass.edgeGlow = 0;
        pass.edgeThickness = 1;
        pass.pulsePeriod = 0;

        pass.selectedObjects = [];

        return pass;
    }

    set(root) {
        this.object = root && this.editor.filters.isSelectable(root)
            ? root
            : null;

        this.outline.selectedObjects = this.object ? [this.object] : [];

        this.hover(null);
        this.updateLights();

        this.gizmo.detach();

        if (this.object) {
            this.gizmo.attach(this.object);
        }

        this.toolbar.hidden = !this.object;

        this.editor.onUpdate?.();
    }

    updateLights() {
        let count = 0;

        for (const instance of this.editor.instances) {
            instance.traverse(node => {
                if (!node.isSpotLight || !node.userData.isMuseumSpot) return;

                const enabled = instance === this.object &&
                    count < EditorSelection.MAX_LIGHTS;

                if (!enabled && node.visible && node.shadow) {
                    node.shadow.dispose();
                    node.shadow.map = null;
                    node.shadow.mapPass = null;
                }

                if (enabled) {
                    count++;
                    node.shadow.needsUpdate = true;
                }

                node.visible = enabled;
            });
        }
    }

    hover(root) {
        this.hoverOutline.selectedObjects =
            root && root !== this.object ? [root] : [];
    }

    rotate(clockwise) {
        if (!this.object || this.dragging) return;

        this.object.rotation.y += clockwise
            ? -Math.PI / 2
            : Math.PI / 2;

        this.editor.changed();
    }

    updateToolbar() {
        if (!this.object) {
            this.toolbar.hidden = true;
            return;
        }

        const bounds = new THREE.Box3();
        const box = new THREE.Box3();

        this.object.updateWorldMatrix(true, true);

        this.object.traverseVisible(node => {
            if (!node.isMesh || node.userData.isLightPath) return;

            if (!node.geometry.boundingBox) {
                node.geometry.computeBoundingBox();
            }

            box.copy(node.geometry.boundingBox);
            box.applyMatrix4(node.matrixWorld);
            bounds.union(box);
        });

        const point = bounds.isEmpty()
            ? this.object.getWorldPosition(new THREE.Vector3())
            : bounds.getCenter(new THREE.Vector3());

        if (!bounds.isEmpty()) {
            point.y = bounds.max.y;
        }

        point.project(this.editor.camera);

        if (
            point.x < -1 || point.x > 1 ||
            point.y < -1 || point.y > 1 ||
            point.z < -1 || point.z > 1
        ) {
            this.toolbar.hidden = true;
            return;
        }

        const rect = this.editor.canvas.getBoundingClientRect();

        this.toolbar.hidden = false;

        const x = rect.left + (point.x + 1) * rect.width / 2;
        const y = rect.top + (1 - point.y) * rect.height / 2;

        this.toolbar.style.left = x + 'px';
        this.toolbar.style.top = (y - 12) + 'px';
    }

    resize(width, height) {
        this.composer.setSize(width, height);
    }

    render() {
        this.composer.render();
        this.updateToolbar();
    }
}
`);
    }

    static refactorScene() {
        let scene = this.read('scene.js');

        scene = scene.replace(
            /import \{ TransformControls \}[^\n]*\n/,
            ''
        );

        scene = scene.replace(
            /import \{ EffectComposer \}[^\n]*\n/,
            ''
        );

        scene = scene.replace(
            /import \{ RenderPass \}[^\n]*\n/,
            ''
        );

        scene = scene.replace(
            /import \{ OutlinePass \}[^\n]*\n/,
            ''
        );

        scene = scene.replace(
            /import \{ OutputPass \}[^\n]*\n/,
            ''
        );

        scene = scene.replace(
            "import * as THREE from 'three';",
            "import * as THREE from 'three';\n" +
            "import { EditorSelection } from './selection.js';\n" +
            "import { EditorFilters } from './filters.js';"
        );

        scene = scene.replace(
            'this.selection = [];',
            'this.placementRotation = 0;'
        );

        scene = scene.replace(
            '        this.gizmoDragging = false;\n' +
            '        this.lastGizmoPosition = new THREE.Vector3();\n' +
            '        this.dragOrigin = new THREE.Vector3();\n' +
            '        this.dragPositions = new Map();\n',
            ''
        );

        scene = scene.replace(
            'this.initializeGizmo();\n' +
            '        this.initializeOutlines();',
            'this.filters = new EditorFilters(this);\n' +
            '        this.selection = new EditorSelection(this);'
        );

        scene = scene.replace(
            '        this.gizmoPivot = new THREE.Object3D();\n' +
            '        this.root.add(this.gizmoPivot);\n',
            ''
        );

        const previousSelection = this.section(
            scene,
            '    initializeGizmo() {',
            '    attachEvents() {'
        );

        scene = this.replace(
            scene,
            previousSelection,
            String.raw`
    get selected() {
        return this.selection.object;
    }

    get gizmo() {
        return this.selection.gizmo;
    }

    get gizmoDragging() {
        return this.selection.dragging;
    }

`
        );

        scene = scene.replaceAll(
            'this.setSelection([])',
            'this.setSelection(null)'
        );

        scene = scene.replace(
            'this.composer.setSize(width, height);',
            'this.selection.resize(width, height);'
        );

        const previousPick = this.section(
            scene,
            '    pick(event) {',
            '    onPointerDown(event) {'
        );

        scene = this.replace(
            scene,
            previousPick,
            String.raw`
    pick(event) {
        const rect = this.canvas.getBoundingClientRect();

        if (
            event.clientX < rect.left ||
            event.clientY < rect.top ||
            event.clientX > rect.right ||
            event.clientY > rect.bottom
        ) {
            return null;
        }

        this.pointer.set(
            (event.clientX - rect.left) / rect.width * 2 - 1,
            -(event.clientY - rect.top) / rect.height * 2 + 1
        );

        this.raycaster.setFromCamera(this.pointer, this.camera);

        const roots = this.instances.filter(root => this.filters.isSelectable(root));

        const intersections = this.raycaster.intersectObjects(roots, true);

        for (const hit of intersections) {
            const material = Array.isArray(hit.object.material)
                ? hit.object.material[hit.face?.materialIndex ?? 0]
                : hit.object.material;

            if (!material?.visible || material.opacity === 0) continue;

            let parent = hit.object;
            let visible = true;

            while (parent && !roots.includes(parent)) {
                if (!parent.visible || parent.userData.isLightPath) {
                    visible = false;
                    break;
                }

                parent = parent.parent;
            }

            if (visible && parent) return parent;
        }

        return null;
    }

`
        );

        scene = this.replace(
            scene,
            '        this.hoverOutline.selectedObjects = [];\n' +
            '        const hovered = this.pick(event);\n' +
            '        if (hovered && !this.selection.includes(hovered)) this.hoverOutline.selectedObjects = [hovered];',
            '        this.selection.hover(this.pick(event));'
        );

        const previousPointerUp = this.section(
            scene,
            '    onPointerUp(event) {',
            '    onWheel(event) {'
        );

        scene = this.replace(
            scene,
            previousPointerUp,
            String.raw`
    onPointerUp(event) {
        if (!this.pointerDown) return;

        const down = this.pointerDown;

        this.pointerDown = null;

        if (
            !down.moved &&
            down.button === 0 &&
            !this.gizmoDragging &&
            !this.gizmo.axis &&
            down.hit
        ) {
            this.setSelection(down.hit);
        }
    }

`
        );

        const previousInstances = this.section(
            scene,
            '    add(id, position) {',
            '    onDragOver(event) {'
        );

        scene = this.replace(
            scene,
            previousInstances,
            String.raw`
    add(id, position, rotation = 0) {
        const root = this.assets.instantiate(id);

        root.position.copy(this.snap(position || new THREE.Vector3()));
        root.rotation.y = rotation;

        this.root.add(root);
        this.instances.push(root);

        this.filters.apply(root);

        this.setSelection(root);
        this.changed();

        return root;
    }

    setSelection(root) {
        this.selection.set(root);
    }

    remove(root) {
        if (!this.instances.includes(root)) return;

        if (this.selected === root) {
            this.setSelection(null);
        }

        this.filters.restore(root);

        root.removeFromParent();

        this.instances.splice(this.instances.indexOf(root), 1);

        root.traverse(node => {
            node.shadow?.dispose();
            node.geometry?.dispose();

            for (const material of [].concat(node.material || [])) {
                material.dispose();
            }
        });

        this.selection.hover(null);
        this.changed();
    }

    removeSelection() {
        if (this.selected) {
            this.remove(this.selected);
        }
    }

    clear() {
        this.setSelection(null);

        for (const root of [...this.instances]) {
            this.remove(root);
        }
    }

`
        );

        scene = scene.replace(
            'const ghost = this.assets.instantiate(id);',
            'const ghost = this.assets.instantiate(id);\n' +
            '        ghost.rotation.y = this.placementRotation;'
        );

        scene = scene.replaceAll(
            'this.hoverOutline.selectedObjects = [];',
            'this.selection.hover(null);'
        );

        scene = scene.replace(
            'if (point) this.add(id, point);',
            'if (point) this.add(id, point, this.placementRotation);'
        );

        scene = scene.replace(
            'this.composer.render();',
            'this.selection.render();'
        );

        this.stage('scene.js', scene);
    }

    static createApp() {
        this.stage('app.js', String.raw`
import { Assets } from './assets.js';
import { MuseumScene } from './scene.js';
import { MuseumIO } from './io.js';
import { EditorLibrary } from './library.js';

export class MuseumApp {
    constructor() {
        this.assets = new Assets();
        this.editor = null;
        this.io = null;
        this.library = null;
        this.busy = false;

        this.status = document.getElementById('status');
        this.fileInput = document.getElementById('file-input');
    }

    async start() {
        try {
            this.setStatus('Loading assets...');

            await this.assets.load();

            this.editor = new MuseumScene(
                document.getElementById('scene'),
                this.assets
            );

            this.io = new MuseumIO(
                this.editor,
                this.assets,
                message => this.setStatus(message)
            );

            this.library = new EditorLibrary(this.editor, this.assets);

            this.bindUI();
            this.setStatus('');
        } catch (error) {
            this.setStatus('Error: ' + error.message);
            console.error(error);
        }
    }

    setStatus(message) {
        this.status.textContent = message;
    }

    bindUI() {
        document.getElementById('import-glb').addEventListener('click', () => {
            this.fileInput.click();
        });

        this.fileInput.addEventListener('change', async () => {
            const file = this.fileInput.files?.[0];

            if (file) {
                await this.runOperation(() => this.io.importGLB(file));
            }

            this.fileInput.value = '';
        });

        document.getElementById('export-glb').addEventListener('click', () => {
            this.runOperation(() => this.io.exportGLB());
        });

        document.getElementById('export-png').addEventListener('click', () => {
            this.runOperation(() => this.io.exportPNG());
        });

        document.getElementById('clear').addEventListener('click', () => {
            this.editor.clear();
            this.setStatus('Scene cleared');
        });

        window.addEventListener('keydown', event => {
            if (this.busy || event.repeat) return;

            if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLTextAreaElement ||
                event.target?.isContentEditable
            ) {
                return;
            }

            if (
                (event.key === 'Delete' || event.key === 'Backspace') &&
                this.editor.selected
            ) {
                event.preventDefault();
                this.editor.removeSelection();
            }
        });
    }

    async runOperation(operation) {
        if (this.busy) return;

        this.busy = true;

        const root = document.getElementById('editor');
        const buttons = document.querySelectorAll('#toolbar button');

        this.editor.stopPlacement();
        this.editor.pointerDown = null;

        root.classList.add('busy');

        for (const button of buttons) {
            button.disabled = true;
        }

        try {
            await operation();
        } catch (error) {
            this.setStatus('Error: ' + error.message);
            console.error(error);
        } finally {
            root.classList.remove('busy');

            for (const button of buttons) {
                button.disabled = false;
            }

            this.busy = false;
        }
    }
}

new MuseumApp().start();
`);
    }

    static refactorHTML() {
        let html = this.read('index.html');

        const rotationLeft = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M88 256L232 256C241.7 256 250.5 250.2 254.2 241.2C257.9 232.2 255.9 221.9 249 215L202.3 168.3C277.6 109.7 386.6 115 455.8 184.2C530.8 259.2 530.8 380.7 455.8 455.7C380.8 530.7 259.3 530.7 184.3 455.7C174.1 445.5 165.3 434.4 157.9 422.7C148.4 407.8 128.6 403.4 113.7 412.9C98.8 422.4 94.4 442.2 103.9 457.1C113.7 472.7 125.4 487.5 139 501C239 601 401 601 501 501C601 401 601 239 501 139C406.8 44.7 257.3 39.3 156.7 122.8L105 71C98.1 64.2 87.8 62.1 78.8 65.8C69.8 69.5 64 78.3 64 88L64 232C64 245.3 74.7 256 88 256z"/></svg>';

        const rotationRight = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M552 256L408 256C398.3 256 389.5 250.2 385.8 241.2C382.1 232.2 384.1 221.9 391 215L437.7 168.3C362.4 109.7 253.4 115 184.2 184.2C109.2 259.2 109.2 380.7 184.2 455.7C259.2 530.7 380.7 530.7 455.7 455.7C465.9 445.5 474.7 434.4 482.1 422.7C491.6 407.8 511.4 403.4 526.3 412.9C541.2 422.4 545.6 442.2 536.1 457.1C526.3 472.7 514.6 487.5 501 501C401 601 239 601 139 501C39 401 39 239 139 139C233.2 44.7 382.7 39.4 483.3 122.8L535 71C541.9 64.1 552.2 62.1 561.2 65.8C570.2 69.5 576 78.3 576 88L576 232C576 245.3 565.3 256 552 256z"/></svg>';

        const remove = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M232.7 69.9L224 96L128 96C110.3 96 96 110.3 96 128C96 145.7 110.3 160 128 160L512 160C529.7 160 544 145.7 544 128C544 110.3 529.7 96 512 96L416 96L407.3 69.9C402.9 56.8 390.7 48 376.9 48L263.1 48C249.3 48 237.1 56.8 232.7 69.9zM512 208L128 208L149.1 531.1C150.7 556.4 171.7 576 197 576L443 576C468.3 576 489.3 556.4 490.9 531.1L512 208z"/></svg>';

        const selection = this.section(
            html,
            '        <aside id="selection-panel"',
            '        <section id="library"'
        );

        html = this.replace(
            html,
            selection,
            '        <aside id="selection-panel" class="panel" hidden>\n' +
            '            <button id="rotate-ccw" class="icon-button" type="button" aria-label="Rotate left">' + rotationLeft + '</button>\n' +
            '            <button id="rotate-cw" class="icon-button" type="button" aria-label="Rotate right">' + rotationRight + '</button>\n' +
            '            <button id="delete-selection" class="icon-button danger" type="button" aria-label="Remove">' + remove + '</button>\n' +
            '        </aside>\n\n' +
            '        <aside id="category-filters" class="panel"></aside>\n\n'
        );

        html = this.replace(
            html,
            '<nav id="categories" aria-label="Asset categories"></nav>',
            '<div id="library-header">\n' +
            '                <nav id="categories" aria-label="Asset categories"></nav>\n' +
            '                <div id="library-actions">\n' +
            '                    <button id="library-left" class="icon-button" type="button" aria-label="Rotate library left">' + rotationLeft + '</button>\n' +
            '                    <button id="library-right" class="icon-button" type="button" aria-label="Rotate library right">' + rotationRight + '</button>\n' +
            '                </div>\n' +
            '            </div>'
        );

        this.stage('index.html', html);
    }

    static refactorCSS() {
        let css = this.read('style.css');

        css = this.replace(
            css,
            this.section(css, '#selection-panel {', '#library {'),
            ''
        );

        css = css.replace(
            /    #selection-panel \{\n        top: 124px;\n    \}\n/,
            ''
        );

        css += String.raw`

.icon-button {
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 7px;
}

.icon-button svg {
    display: block;
    width: 18px;
    height: 18px;
    fill: currentColor;
    pointer-events: none;
}

#selection-panel {
    display: flex;
    gap: 4px;
    padding: 4px;
    width: max-content;
    border-radius: 9px;
    transform: translate(-50%, -100%);
    z-index: 4;
}

#selection-panel[hidden] {
    display: none;
}

#library-header {
    display: flex;
    align-items: center;
    gap: 12px;
}

#categories {
    flex: 1;
    min-width: 0;
}

#library-actions {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
}

#category-filters {
    right: 16px;
    bottom: 236px;
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    max-width: calc(100vw - 32px);
    gap: 4px;
    padding: 5px;
    border-radius: 9px;
}

#category-filters button {
    font-size: 11px;
    padding: 5px 8px;
    border-radius: 6px;
}

#editor.busy #scene,
#editor.busy #library,
#editor.busy #category-filters,
#editor.busy #selection-panel {
    pointer-events: none;
}

@media (max-width: 650px) {
    #category-filters {
        bottom: 212px;
    }
}
`;

        this.stage('style.css', css);
    }

    static validate() {
        for (const [name, content] of this.files) {
            if (!name.endsWith('.js')) continue;

            const result = spawnSync(
                process.execPath,
                ['--input-type=module', '--check'],
                {
                    input: content,
                    encoding: 'utf8'
                }
            );

            if (result.status !== 0) {
                throw new Error(name + ':\n' + result.stderr);
            }
        }
    }

    static run() {
        for (const name of [
            'library.js',
            'selection.js',
            'filters.js',
            'geometry.js',
            'output.js',
            'exporter.js',
            'lightmap-allocator.js',
            'grayscale-png.js'
        ]) {
            if (existsSync(this.directory + name)) {
                throw new Error('Destination already exists: ' + name);
            }
        }

        this.refactorGlass();
        this.refactorLightmap();
        this.refactorIO();
        this.refactorBaking();
        this.refactorLibrary();
        this.createFilters();
        this.createSelection();
        this.refactorScene();
        this.createApp();
        this.refactorHTML();
        this.refactorCSS();

        this.validate();

        for (const [name, content] of this.files) {
            writeFileSync(this.directory + name, content, 'utf8');

            console.info('[Updated] editor/' + name);
        }

        console.info('[Migration] Editor refactored successfully');
    }
}

EditorMigration.run();