import * as THREE from 'three';

export class EditorLibrary {
    constructor(editor, assets) {
        this.editor = editor;
        this.assets = assets;
        this.thumbnails = new Map();
        this.activeCategory = null;
        this.rotation = 0;

        this.previewRenderer = null;

        this.dragImage = document.createElement('canvas');
        this.dragImage.width = 1;
        this.dragImage.height = 1;

        this.dragImage.style.position = 'fixed';
        this.dragImage.style.left = '0';
        this.dragImage.style.top = '0';
        this.dragImage.style.pointerEvents = 'none';
        this.dragImage.setAttribute('aria-hidden', 'true');

        document.body.append(this.dragImage);

        this.editor.filters.onCategoryChange = () => {
            this.updateAvailability();
        };
        this.categories = document.getElementById('categories');
        this.variations = document.getElementById('variations');
        document.getElementById('library-left').addEventListener('click', () => this.rotate(false));
        document.getElementById('library-right').addEventListener('click', () => this.rotate(true));
        this.renderCategories();
    }

    rotate(clockwise) {
        const delta = clockwise ? -Math.PI / 2 : Math.PI / 2;
        this.rotation = THREE.MathUtils.euclideanModulo(this.rotation + delta, Math.PI * 2);
        this.editor.placementRotation = this.rotation;
        this.openCategory(this.activeCategory);
    }

    renderCategories() {
        this.categories.replaceChildren();
        for (const category of this.assets.categories.keys()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = category;
            button.classList.toggle('active', category === this.activeCategory);
            button.addEventListener('click', () => this.openCategory(category));
            this.categories.append(button);
        }
        const first = this.assets.categories.keys().next().value;
        if (first) this.openCategory(first);
    }

    openCategory(category) {
        this.activeCategory = category;
        for (const button of this.categories.children) button.classList.toggle('active', button.textContent === category);
        this.variations.replaceChildren();
        for (const id of this.assets.categories.get(category) || []) {
            const tile = document.createElement('div');
            tile.className = 'asset-tile';
            tile.draggable = this.editor.filters.canPlace(id);
            tile.dataset.assetId = id;
            const image = document.createElement('img');
            image.alt = id;
            image.draggable = false;
            image.src = this.thumbnail(id);
            const label = document.createElement('span');
            label.textContent = id;
            tile.append(image, label);

            tile.addEventListener('dragstart', event => {
                if (!this.editor.filters.canPlace(id)) {
                    event.preventDefault();
                    return;
                }

                event.dataTransfer.setData(
                    'application/x-museum-asset',
                    id
                );

                event.dataTransfer.effectAllowed = 'copy';

                event.dataTransfer.setDragImage(
                    this.dragImage,
                    0,
                    0
                );

                this.editor.startPlacement(id);
            });
            tile.addEventListener('dragend', () => this.editor.stopPlacement());
            this.variations.append(tile);
        }

        this.updateAvailability();
    }


    updateAvailability() {
        for (const tile of this.variations.children) {
            const enabled = this.editor.filters.canPlace(
                tile.dataset.assetId
            );

            tile.draggable = enabled;

            tile.classList.toggle('disabled', !enabled);
            tile.setAttribute('aria-disabled', String(!enabled));
        }

        for (const button of this.categories.children) {
            const enabled = this.editor.filters.isCategoryEnabled(
                button.textContent
            );

            button.classList.toggle(
                'category-disabled',
                !enabled
            );
        }
    }

    thumbnail(id) {
        const key = id + ":" + this.rotation;
        if (this.thumbnails.has(key)) return this.thumbnails.get(key);
        if (!this.previewRenderer) {
            this.previewRenderer = new THREE.WebGLRenderer({
                antialias: true,
                alpha: true,
                preserveDrawingBuffer: true
            });
            this.previewRenderer.setPixelRatio(1);
            this.previewRenderer.setSize(160, 118);
            this.previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
            this.previewRenderer.toneMapping = THREE.ACESFilmicToneMapping;
        }
        const scene = new THREE.Scene();
        scene.background = new THREE.Color('#edf2f6');
        scene.add(new THREE.AmbientLight(0xffffff, 1.8));
        const light = new THREE.DirectionalLight(0xffffff, 2.5);
        light.position.set(-6, 12, 9);
        scene.add(light);
        const root = this.assets.instantiate(id);
        root.rotation.y = this.rotation;
        root.updateMatrixWorld(true);
        scene.add(root);
        const bounds = new THREE.Box3().setFromObject(root);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3());
        const extent = Math.max(4.5, size.x, size.z, size.y * 1.4);
        const height = extent * 1.22;
        const camera = new THREE.OrthographicCamera(-height * 160 / 236, height * 160 / 236, height / 2, -height / 2, 0.1, 100);
        const direction = new THREE.Vector3(1, 2.85, 1).normalize();
        camera.position.copy(center).addScaledVector(direction, 30);
        camera.lookAt(center);
        this.previewRenderer.render(scene, camera);
        const data = this.previewRenderer.domElement.toDataURL('image/png');
        this.thumbnails.set(key, data);
        root.traverse((node) => {
            node.geometry?.dispose();
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            for (const material of materials) material?.dispose();
        });
        return data;
    }
}
