import * as THREE from 'three';
import { EditorSelection } from './selection.js';
import { EditorFilters } from './filters.js';
import { EditorMarkers } from './markers.js';
import { EditorArtworks } from './artworks.js';
import { EditorStart } from './start.js';

export class MuseumScene {
    static GRID_SIZE = 1;
    static VIEW_HEIGHT = 28;
    static EDGE_MARGIN = 65;

    constructor(canvas, assets, onUpdate) {
        this.canvas = canvas;
        this.assets = assets;
        this.onUpdate = onUpdate;
        this.root = new THREE.Scene();
        this.root.background = new THREE.Color('#e3e9ee');
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.1;

        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
        this.target = new THREE.Vector3();
        this.camera.position.set(17, 50, 17);
        this.camera.lookAt(this.target);
        this.instances = [];
        this.placementRotation = 0;
        this.revision = 0;
        this.raycaster = new THREE.Raycaster();
        this.pointer = new THREE.Vector2();
        this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        this.pointerDown = null;
        this.edgePointer = null;
        this.placement = null;
        this.previousFrame = performance.now();
        this.initializeScene();

        this.start = new EditorStart();

        this.root.add(this.start);
        this.filters = new EditorFilters(this);
        this.selection = new EditorSelection(this);
        this.markers = new EditorMarkers(this);
        this.artworks = new EditorArtworks(this);
        this.attachEvents();
        this.resize();
        this.animate();
    }

    initializeScene() {
        const grid = new THREE.GridHelper(200, 200, 0xaab8c5, 0xcbd5de);
        grid.material.transparent = true;
        grid.material.opacity = 0.65;
        grid.position.y = -0.012;
        this.root.add(grid);
        this.root.add(new THREE.AmbientLight(0xffffff, 1.25));
        const sun = new THREE.DirectionalLight(0xffffff, 2.2);
        sun.position.set(-15, 30, 20);
        this.root.add(sun);
    }


    get selected() {
        return this.selection.object;
    }

    get gizmo() {
        return this.selection.gizmo;
    }

    get gizmoDragging() {
        return this.selection.dragging;
    }

    attachEvents() {
        this.canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event));
        window.addEventListener('pointermove', (event) => this.onPointerMove(event));
        window.addEventListener('pointerup', (event) => this.onPointerUp(event));
        this.canvas.addEventListener('dblclick', (event) => {
            if (!this.pick(event)) this.setSelection(null);
        });
        this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
        this.canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
        this.canvas.addEventListener('dragenter', (event) => this.onDragOver(event));
        this.canvas.addEventListener('dragover', (event) => this.onDragOver(event));
        this.canvas.addEventListener('drop', (event) => this.onDrop(event));
        window.addEventListener('dragend', () => this.stopPlacement());
        window.addEventListener('resize', () => this.resize());
    }

    resize() {
        const width = Math.max(this.canvas.clientWidth, 1);
        const height = Math.max(this.canvas.clientHeight, 1);
        const half = MuseumScene.VIEW_HEIGHT / 2;
        const aspect = width / height;
        this.camera.left = -half * aspect;
        this.camera.right = half * aspect;
        this.camera.top = half;
        this.camera.bottom = -half;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(width, height, false);
        this.selection.resize(width, height);
    }

    screenToGround(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        this.raycaster.setFromCamera(this.pointer, this.camera);
        return this.raycaster.ray.intersectPlane(this.plane, new THREE.Vector3());
    }

    snap(point) {
        if (!point) return null;
        return new THREE.Vector3(Math.round(point.x), 0, Math.round(point.z));
    }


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

        const roots = [
            ...this.instances,
            this.start
        ].filter(
            root => this.filters.isSelectable(root)
        );

        const assetRoots = new Set(roots);

        const artworkRoots = new Set(
            this.artworks.roots
        );

        const intersections =
            this.raycaster.intersectObjects(roots, true);

        for (const hit of intersections) {
            const material = Array.isArray(hit.object.material)
                ? hit.object.material[hit.face?.materialIndex ?? 0]
                : hit.object.material;

            if (!material?.visible || material.opacity === 0) {
                continue;
            }

            let parent = hit.object;
            let target = null;

            while (parent) {
                if (
                    !parent.visible ||
                    parent.userData.isLightPath
                ) {
                    target = null;
                    break;
                }

                if (artworkRoots.has(parent)) {
                    if (!this.filters.isSelectable(parent)) {
                        target = null;
                        break;
                    }

                    target = parent;
                }

                if (assetRoots.has(parent)) {
                    target ??= parent;
                    break;
                }

                parent = parent.parent;
            }

            if (target) {
                return target;
            }
        }

        return null;
    }

    onPointerDown(event) {
        if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
        if (this.gizmo.axis || this.gizmoDragging || this.placement) return;
        this.pointerDown = {
            x: event.clientX,
            y: event.clientY,
            world: this.screenToGround(event.clientX, event.clientY),
            hit: this.pick(event),
            moved: false,
            button: event.button
        };
    }

    onPointerMove(event) {
        if (this.gizmoDragging) {
            this.edgePointer = { x: event.clientX, y: event.clientY };
            return;
        }
        if (this.placement) {
            this.movePlacement(event);
            return;
        }
        if (this.pointerDown) {
            const down = this.pointerDown;
            if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) down.moved = true;
            if (down.moved) {
                const world = this.screenToGround(event.clientX, event.clientY);
                if (world && down.world) this.pan(down.world.clone().sub(world));
            }
            return;
        }
        this.selection.hover(this.pick(event));
    }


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

    onWheel(event) {
        event.preventDefault();
        const before = this.screenToGround(event.clientX, event.clientY);
        this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * Math.exp(-event.deltaY * 0.0012), 0.35, 5);
        this.camera.updateProjectionMatrix();
        const after = this.screenToGround(event.clientX, event.clientY);
        if (before && after) this.pan(before.sub(after));
    }

    pan(delta) {
        delta.y = 0;
        this.target.add(delta);
        this.camera.position.add(delta);
        this.camera.updateMatrixWorld();
    }



    add(id, position, rotation = 0, record = {}) {
        const root = this.assets.instantiate(id);

        root.position.copy(this.snap(position || new THREE.Vector3()));
        root.rotation.y = rotation;

        if (Array.isArray(record.quaternion)) {
            root.quaternion.fromArray(record.quaternion);
        }

        if (Array.isArray(record.scale)) {
            root.scale.fromArray(record.scale);
        }

        if (record.instanceId) {
            root.userData.instanceId = record.instanceId;
        }

        this.markers.attach(root, record.markers ?? []);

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
        if (!root || root.userData.isMuseumStart) {
            return;
        }

        if (root.userData.isMuseumArtwork) {
            this.artworks.removeRoot(root);
            return;
        }

        if (!this.instances.includes(root)) return;

        if (this.selected === root) {
            this.setSelection(null);
        }

        this.markers.detach(root);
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

        this.markers.reset();

        this.start.reset();

        this.changed();
    }


    onDragOver(event) {
        const transfer = event.dataTransfer;

        if (!transfer) return;

        const types = Array.from(transfer.types || []);

        if (!types.includes('application/x-museum-asset')) {
            return;
        }

        event.preventDefault();

        const id =
            transfer.getData('application/x-museum-asset') ||
            this.placement?.id;

        if (!this.filters.canPlace(id)) {
            transfer.dropEffect = 'none';

            this.stopPlacement();

            return;
        }

        transfer.dropEffect = 'copy';

        if (!this.placement || this.placement.id !== id) {
            this.startPlacement(id);
        }

        this.movePlacement(event);
    }

    startPlacement(id) {
        this.stopPlacement();
        if (!this.filters.canPlace(id)) return;
        const ghost = this.assets.instantiate(id);
        ghost.rotation.y = this.placementRotation;
        ghost.traverse((node) => {
            if (node.isLight) node.castShadow = false;
            if (!node.isMesh) return;

            node.castShadow = false;
            const originals = Array.isArray(node.material) ? node.material : [node.material];
            const materials = originals.map((m) => {
                const copy = m.clone();
                copy.transparent = true;
                copy.opacity = Math.min(0.55, copy.opacity);
                copy.depthWrite = false;
                return copy;
            });
            node.material = Array.isArray(node.material) ? materials : materials[0];
        });
        this.placement = { id, ghost, point: null };
        this.root.add(ghost);
        this.selection.hover(null);
    }

    movePlacement(event) {
        if (!this.placement) return;
        const point = this.snap(this.screenToGround(event.clientX, event.clientY));
        if (point) {
            this.placement.ghost.position.copy(point);
            this.placement.point = point;
            this.edgePointer = { x: event.clientX, y: event.clientY };
        }
    }


    onDrop(event) {
        const transfer = event.dataTransfer;

        const id =
            transfer?.getData('application/x-museum-asset') ||
            this.placement?.id;

        const types = Array.from(transfer?.types || []);

        if (!id && !types.includes('application/x-museum-asset')) {
            return;
        }

        event.preventDefault();

        if (!this.filters.canPlace(id)) {
            this.stopPlacement();
            return;
        }

        const point = this.snap(
            this.screenToGround(
                event.clientX,
                event.clientY
            )
        );

        this.stopPlacement();

        if (point) {
            this.add(
                id,
                point,
                this.placementRotation
            );
        }
    }

    stopPlacement() {
        if (!this.placement) return;
        this.root.remove(this.placement.ghost);
        this.placement.ghost.traverse((node) => {
            node.geometry?.dispose();
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            for (const material of materials) material?.dispose();
        });
        this.placement = null;
        this.edgePointer = null;
    }

    autoPan(seconds) {
        if ((!this.placement && !this.gizmoDragging) || !this.edgePointer) return;
        const rect = this.canvas.getBoundingClientRect();
        const px = this.edgePointer.x - rect.left;
        const py = this.edgePointer.y - rect.top;
        const margin = MuseumScene.EDGE_MARGIN;
        const x = px < margin ? -(margin - px) / margin : px > rect.width - margin ? (px - rect.width + margin) / margin : 0;
        const y = py < margin ? (margin - py) / margin : py > rect.height - margin ? -(py - rect.height + margin) / margin : 0;
        if (!x && !y) return;
        const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
        const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1).setY(0).normalize();
        const speed = 14 * seconds / this.camera.zoom;
        this.pan(right.multiplyScalar(x * speed).add(up.multiplyScalar(y * speed)));
        if (this.placement) {
            const point = this.snap(this.screenToGround(this.edgePointer.x, this.edgePointer.y));
            if (point) this.placement.ghost.position.copy(point);
        }
    }

    changed() {
        this.revision++;
        this.onUpdate?.();
    }

    animate() {
        requestAnimationFrame(() => this.animate());
        const now = performance.now();
        const dt = Math.min((now - this.previousFrame) / 1000, 0.05);
        this.previousFrame = now;
        this.autoPan(dt);
        this.selection.render();
        this.markers.update();
    }
}
