import * as THREE from 'three';

export class MuseumInfo {
    static FADE_DURATION = 0.25;
    static SCREEN_FRACTION = 0.7;
    static RENDER_ORDER = Number.MAX_SAFE_INTEGER;

    constructor(loader) {
        this.loader = loader;

        this.raycaster = new THREE.Raycaster();
        this.center = new THREE.Vector2();

        this.cameraPosition = new THREE.Vector3();

        this.panel = null;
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

        const panel = this.show(
            hit.marker,
            hit.point,
            camera,
            id
        );

        return panel ? hit.marker : null;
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

        // Panel UV coordinates start at the bottom-left.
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

        const material = new THREE.MeshBasicMaterial({
            map: texture,

            color: 0xffffff,
            opacity: 0,

            transparent: true,
            blending: THREE.NormalBlending,

            depthTest: false,
            depthWrite: false,

            toneMapped: false,
            fog: false,
            side: THREE.FrontSide
        });

        const panel = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            material
        );

        panel.name =
            'MuseumInfoPopup-' + marker.name;

        panel.userData.isMuseumInfoPopup = true;

        panel.renderOrder = MuseumInfo.RENDER_ORDER;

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

        panel.scale.set(
            size.width,
            size.height,
            1
        );

        this.loader.scene.updateWorldMatrix(true, false);

        panel.position.copy(
            this.loader.scene.worldToLocal(point.clone())
        );

        const cameraQuaternion = camera.getWorldQuaternion(
            new THREE.Quaternion()
        );

        const sceneQuaternion = this.loader.scene.getWorldQuaternion(
            new THREE.Quaternion()
        );

        panel.quaternion.copy(
            sceneQuaternion.invert().multiply(cameraQuaternion)
        );

        this.loader.scene.add(panel);

        panel.updateMatrix();
        panel.matrixAutoUpdate = false;
        panel.updateMatrixWorld(true);

        this.panel = panel;
        this.currentMarker = id;

        this.opacity = 0;
        this.targetOpacity = 1;

        return panel;
    }

    update(delta) {
        if (!this.panel) return;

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

        this.panel.material.opacity = this.opacity;

        if (
            this.opacity === 0 &&
            this.targetOpacity === 0
        ) {
            this.destroyPanel();
        }
    }

    close(immediate = false) {
        this.targetOpacity = 0;

        if (immediate || this.opacity === 0) {
            this.destroyPanel();
        }
    }

    destroyPanel() {
        if (this.panel) {
            this.panel.removeFromParent();

            // Dispose the region texture, not the shared atlas.

            this.panel.material.map?.dispose();
            this.panel.material.dispose();
            this.panel.geometry.dispose();
        }

        this.panel = null;
        this.currentMarker = null;

        this.opacity = 0;
        this.targetOpacity = 0;
    }

    dispose() {
        this.close(true);
    }
}
