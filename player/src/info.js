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
