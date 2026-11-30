import * as THREE from 'three';

export class MuseumVisibility {
    static ENABLED = true;
    static MAX_PIXEL_RATIO = 1.25;
    static INSTANCE_CULLING = true;
    static GLOW_MAX_DISTANCE = Infinity;
    static DEBUG = true;

    constructor(model) {
        this.model = model;

        this.frustum = new THREE.Frustum();
        this.projectionMatrix = new THREE.Matrix4();
        this.cameraPosition = new THREE.Vector3();
        this.worldPosition = new THREE.Vector3();

        this.batches = [];
        this.glows = [];

        this.totalInstances = 0;
        this.visibleInstances = 0;
        this.visibleGlows = 0;

        this.prepare();
    }

    prepare() {
        this.model.updateMatrixWorld(true);


        this.model.traverseVisible((node) => {
            if (this.isExternalArtwork(node)) return;

            if (node.isInstancedMesh) {
                this.prepareBatch(node);
            }

            if (node.isSprite && node.userData.isMuseumGlow) {
                this.glows.push(node);
            }
        });

        console.info('[Museum] Visibility initialized', {
            batches: this.batches.length,
            instances: this.totalInstances,
            glows: this.glows.length
        });
    }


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

    isolateInstanceAttributes(mesh) {
        const source = mesh.geometry;
        const geometry = new THREE.BufferGeometry();

        geometry.name = source.name;
        geometry.setIndex(source.index);

        for (const [name, attribute] of Object.entries(source.attributes)) {
            geometry.setAttribute(
                name,
                attribute.isInstancedBufferAttribute
                    ? attribute.clone()
                    : attribute
            );
        }

        for (const group of source.groups) {
            geometry.addGroup(
                group.start,
                group.count,
                group.materialIndex
            );
        }

        geometry.setDrawRange(
            source.drawRange.start,
            source.drawRange.count
        );

        geometry.boundingBox = source.boundingBox?.clone() ?? null;
        geometry.boundingSphere = source.boundingSphere?.clone() ?? null;

        mesh.geometry = geometry;
    }

    prepareBatch(mesh) {
        if (mesh.morphTexture) {
            console.warn(
                `[Museum] Morph targets are not supported by instance culling: ${mesh.name}`
            );

            return;
        }

        const count = mesh.count;

        const instanceAttributes = Object.values(
            mesh.geometry.attributes
        ).filter((attribute) =>
            attribute.isInstancedBufferAttribute
        );

        if (instanceAttributes.some((attribute) =>
            attribute.meshPerAttribute !== 1 ||
            attribute.count < count
        )) {
            console.warn(
                `[Museum] Unsupported instance attributes: ${mesh.name}`
            );

            return;
        }

        // Keep vertex buffers shared while isolating instance attributes.
        this.isolateInstanceAttributes(mesh);

        const geometry = mesh.geometry;

        if (mesh.userData.isMuseumGlowBatch) {
            const radius = Math.SQRT1_2;

            geometry.boundingBox = new THREE.Box3(
                new THREE.Vector3(-radius, -radius, -radius),
                new THREE.Vector3(radius, radius, radius)
            );

            geometry.boundingSphere = new THREE.Sphere(
                new THREE.Vector3(),
                radius
            );
        } else {
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();
        }

        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();

        const attributes = [
            mesh.instanceMatrix
        ];

        if (mesh.instanceColor) {
            attributes.push(mesh.instanceColor);
        }

        for (const attribute of Object.values(geometry.attributes)) {
            if (attribute.isInstancedBufferAttribute) {
                attributes.push(attribute);
            }
        }

        const buffers = attributes.map((attribute) => {
            attribute.setUsage(THREE.DynamicDrawUsage);

            return {
                attribute,
                original: attribute.array.slice(),
                itemSize: attribute.itemSize
            };
        });

        const bounds = [];

        const localMatrix = new THREE.Matrix4();
        const worldMatrix = new THREE.Matrix4();

        for (let i = 0; i < count; i++) {
            mesh.getMatrixAt(i, localMatrix);

            worldMatrix.multiplyMatrices(
                mesh.matrixWorld,
                localMatrix
            );

            bounds.push(
                geometry.boundingBox
                    .clone()
                    .applyMatrix4(worldMatrix)
            );
        }

        const previousIndices = new Uint32Array(count);

        for (let i = 0; i < count; i++) {
            previousIndices[i] = i;
        }

        this.batches.push({
            mesh,
            count,
            bounds,
            buffers,
            previousIndices,
            previousCount: count,
            visibleIndices: new Uint32Array(count)
        });

        this.totalInstances += count;
    }

    applyVisibility(batch, count) {
        const {
            mesh,
            buffers,
            visibleIndices,
            previousIndices
        } = batch;

        let changed = count !== batch.previousCount;

        if (!changed) {
            for (let i = 0; i < count; i++) {
                if (visibleIndices[i] !== previousIndices[i]) {
                    changed = true;
                    break;
                }
            }
        }

        if (!changed) {
            return;
        }

        for (const buffer of buffers) {
            const {
                attribute,
                original,
                itemSize
            } = buffer;

            for (let i = 0; i < count; i++) {
                const sourceOffset =
                    visibleIndices[i] * itemSize;

                const targetOffset =
                    i * itemSize;

                attribute.array.set(
                    original.subarray(
                        sourceOffset,
                        sourceOffset + itemSize
                    ),
                    targetOffset
                );
            }

            attribute.clearUpdateRanges();

            if (count > 0) {
                attribute.addUpdateRange(
                    0,
                    count * itemSize
                );

                attribute.needsUpdate = true;
            }
        }

        previousIndices.set(
            visibleIndices.subarray(0, count)
        );

        batch.previousCount = count;

        mesh.count = count;
        mesh.visible = count > 0;
    }

    updateBatch(batch) {
        const isGlow =
            batch.mesh.userData.isMuseumGlowBatch === true;

        const maxDistanceSquared =
            MuseumVisibility.GLOW_MAX_DISTANCE ** 2;

        let count = 0;

        for (let i = 0; i < batch.count; i++) {
            const bounds = batch.bounds[i];

            if (!this.frustum.intersectsBox(bounds)) {
                continue;
            }

            if (isGlow) {
                bounds.getCenter(this.worldPosition);

                const distanceSquared =
                    this.cameraPosition.distanceToSquared(
                        this.worldPosition
                    );

                if (distanceSquared > maxDistanceSquared) {
                    continue;
                }
            }

            batch.visibleIndices[count++] = i;
        }

        this.applyVisibility(batch, count);

        return count;
    }

    restoreBatch(batch) {
        for (let i = 0; i < batch.count; i++) {
            batch.visibleIndices[i] = i;
        }

        this.applyVisibility(
            batch,
            batch.count
        );
    }

    restore() {
        for (const batch of this.batches) {
            this.restoreBatch(batch);
        }

        for (const glow of this.glows) {
            glow.visible = true;
        }

        this.visibleInstances = this.totalInstances;
        this.visibleGlows = this.glows.length;
    }

    updateGlows() {
        const maxDistanceSquared =
            MuseumVisibility.GLOW_MAX_DISTANCE ** 2;

        this.visibleGlows = 0;

        for (const glow of this.glows) {
            glow.getWorldPosition(this.worldPosition);

            const distanceSquared =
                this.cameraPosition.distanceToSquared(
                    this.worldPosition
                );

            glow.visible =
                distanceSquared <= maxDistanceSquared &&
                this.frustum.intersectsSprite(glow);

            if (glow.visible) {
                this.visibleGlows++;
            }
        }
    }

    update(camera, renderer) {
        if (
            !MuseumVisibility.ENABLED ||
            renderer.xr.isPresenting
        ) {
            this.restore();
            return;
        }

        camera.updateWorldMatrix(true, false);

        this.cameraPosition.setFromMatrixPosition(
            camera.matrixWorld
        );

        this.projectionMatrix.multiplyMatrices(
            camera.projectionMatrix,
            camera.matrixWorldInverse
        );

        this.frustum.setFromProjectionMatrix(
            this.projectionMatrix,
            camera.coordinateSystem
        );

        this.visibleInstances = 0;

        for (const batch of this.batches) {
            const isGlow =
                batch.mesh.userData.isMuseumGlowBatch === true;

            if (
                MuseumVisibility.INSTANCE_CULLING ||
                isGlow
            ) {
                this.visibleInstances +=
                    this.updateBatch(batch);
            } else {
                this.restoreBatch(batch);

                this.visibleInstances += batch.count;
            }
        }

        this.updateGlows();
    }

    getStats() {
        let totalInstances = 0;
        let visibleInstances = 0;

        let totalGlows = this.glows.length;

        let visibleGlows = this.glows.filter(
            (glow) => glow.visible
        ).length;

        let glowBatches = 0;

        for (const batch of this.batches) {
            const visible = batch.mesh.visible
                ? batch.mesh.count
                : 0;

            if (batch.mesh.userData.isMuseumGlowBatch) {
                totalGlows += batch.count;
                visibleGlows += visible;

                if (visible > 0) {
                    glowBatches++;
                }
            } else {
                totalInstances += batch.count;
                visibleInstances += visible;
            }
        }

        return {
            totalInstances,
            visibleInstances,

            culledInstances:
                totalInstances - visibleInstances,

            totalGlows,
            visibleGlows,

            culledGlows:
                totalGlows - visibleGlows,

            glowBatches
        };
    }
}
