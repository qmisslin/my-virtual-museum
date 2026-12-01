import * as THREE from 'three';

export class MarkerGeometry {
    static EPSILON = 0.00001;

    static type(material) {
        const name = (material?.name || '').trim().toLowerCase();
        const match = /^(template|info|artwork)(?:\.|$)/.exec(name);

        return match?.[1] ?? null;
    }

    static prepareMaterial(material) {
        const type = this.type(material);

        if (type === 'artwork') {
            material.visible = false;
            material.transparent = true;
            material.opacity = 0;
            material.depthWrite = false;
            material.colorWrite = false;
            material.needsUpdate = true;

            return material;
        }

        if (type !== 'template') return material;

        if (!material.isMeshStandardMaterial) {
            const original = material;

            material = new THREE.MeshStandardMaterial({
                name: original.name,
                side: original.side,
                userData: { ...original.userData }
            });

            original.dispose();
        }

        material.visible = true;
        material.transparent = true;
        material.opacity = 0;
        material.depthWrite = false;
        material.alphaTest = 0;
        material.alphaHash = false;
        material.alphaToCoverage = false;
        material.map = null;
        material.alphaMap = null;
        material.normalMap = null;
        material.roughnessMap = null;
        material.metalnessMap = null;
        material.aoMap = null;
        material.emissiveMap = null;
        material.vertexColors = false;
        material.color.setHex(0xffffff);
        material.emissive.setHex(0x000000);
        material.emissiveIntensity = 0;
        material.metalness = 0;
        material.roughness = 1;

        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
            material.transmissionMap = null;
        }

        material.needsUpdate = true;

        return material;
    }

    static positionKey(position, index) {
        const epsilon = this.EPSILON;

        return [
            Math.round(position.getX(index) / epsilon),
            Math.round(position.getY(index) / epsilon),
            Math.round(position.getZ(index) / epsilon)
        ].join(':');
    }

    static vertexKey(geometry, index) {
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');

        let key = this.positionKey(position, index);

        if (uv) {
            key += ':' + Math.round(uv.getX(index) / this.EPSILON);
            key += ':' + Math.round(uv.getY(index) / this.EPSILON);
        }

        return key;
    }

    static components(triangles, keyForVertex) {
        const edges = new Map();
        const adjacency = triangles.map(() => new Set());

        triangles.forEach((triangle, triangleIndex) => {
            const keys = triangle.indices.map(keyForVertex);

            for (let i = 0; i < 3; i++) {
                const edge = [
                    keys[i],
                    keys[(i + 1) % 3]
                ].sort().join('|');

                if (!edges.has(edge)) edges.set(edge, []);

                const neighbors = edges.get(edge);

                for (const neighbor of neighbors) {
                    adjacency[triangleIndex].add(neighbor);
                    adjacency[neighbor].add(triangleIndex);
                }

                neighbors.push(triangleIndex);
            }
        });

        const visited = new Set();
        const components = [];

        for (let i = 0; i < triangles.length; i++) {
            if (visited.has(i)) continue;

            const component = [];
            const pending = [i];

            while (pending.length) {
                const index = pending.pop();

                if (visited.has(index)) continue;

                visited.add(index);
                component.push(triangles[index]);

                for (const neighbor of adjacency[index]) {
                    pending.push(neighbor);
                }
            }

            components.push(component);
        }

        return components;
    }

    static collectTriangles(node) {
        const geometry = node.geometry;
        const position = geometry.getAttribute('position');

        if (!position) return [];

        const index = geometry.index;
        const count = index?.count ?? position.count;
        const materials = [].concat(node.material);

        const ranges = Array.isArray(node.material)
            ? geometry.groups
            : [{ start: 0, count, materialIndex: 0 }];

        const batches = new Map();

        for (const range of ranges) {
            const material = materials[range.materialIndex];
            const type = this.type(material);

            if (!type) continue;

            if (!batches.has(range.materialIndex)) {
                batches.set(range.materialIndex, {
                    type,
                    triangles: []
                });
            }

            const batch = batches.get(range.materialIndex);

            const start = Math.max(
                range.start,
                geometry.drawRange.start
            );

            const end = Math.min(
                range.start + range.count,
                geometry.drawRange.start + geometry.drawRange.count,
                count
            );

            for (let i = start; i + 2 < end; i += 3) {
                batch.triangles.push({
                    offset: i,
                    indices: [
                        index ? index.getX(i) : i,
                        index ? index.getX(i + 1) : i + 1,
                        index ? index.getX(i + 2) : i + 2
                    ]
                });
            }
        }

        return [...batches.values()];
    }

    static createMarker(root, node, nodeIndex, type, triangles) {
        const position = node.geometry.getAttribute('position');
        const uv = node.geometry.getAttribute('uv');

        const indices = triangles.flatMap(triangle => triangle.indices);
        const vertices = new Map();

        for (const index of indices) {
            vertices.set(
                this.positionKey(position, index),
                new THREE.Vector3().fromBufferAttribute(position, index)
            );
        }

        if (triangles.length !== 2 || vertices.size !== 4) {
            throw new Error(
                root.name + ': invalid ' + type + ' quad in ' + node.name
            );
        }

        const center = new THREE.Vector3();

        for (const vertex of vertices.values()) {
            center.add(vertex);
        }

        center.multiplyScalar(0.25);

        let uvBounds = null;

        if (type === 'template') {
            if (!uv) {
                throw new Error(root.name + ': template has no UV0');
            }

            const u = indices.map(index => uv.getX(index));
            const v = indices.map(index => uv.getY(index));

            uvBounds = {
                minU: Math.min(...u),
                minV: Math.min(...v),
                maxU: Math.max(...u),
                maxV: Math.max(...v)
            };

            if (
                uvBounds.maxU - uvBounds.minU < this.EPSILON ||
                uvBounds.maxV - uvBounds.minV < this.EPSILON
            ) {
                throw new Error(root.name + ': degenerate template UV');
            }

            for (const index of indices) {
                const x = uv.getX(index);
                const y = uv.getY(index);

                const edgeU = Math.min(
                    Math.abs(x - uvBounds.minU),
                    Math.abs(x - uvBounds.maxU)
                );

                const edgeV = Math.min(
                    Math.abs(y - uvBounds.minV),
                    Math.abs(y - uvBounds.maxV)
                );

                if (edgeU > this.EPSILON || edgeV > this.EPSILON) {
                    throw new Error(root.name + ': template UV must be rectangular');
                }
            }
        }

        const offsets = triangles.map(triangle => triangle.offset);
        const key = type + ':' + nodeIndex + ':' + Math.min(...offsets);

        return {
            key,
            type,
            root,
            node,
            center,
            indices,
            offsets,
            uvBounds
        };
    }

    static scan(root) {
        const markers = [];
        let nodeIndex = 0;

        root.traverse(node => {
            if (!node.isMesh || node.userData.isLightPath) return;

            const currentIndex = nodeIndex++;

            for (const batch of this.collectTriangles(node)) {
                let components = this.components(
                    batch.triangles,
                    index => String(index)
                );

                // Recover shared edges in non-indexed or split geometry.
                if (components.some(component => component.length !== 2)) {
                    components = this.components(
                        batch.triangles,
                        index => this.vertexKey(node.geometry, index)
                    );
                }

                for (const component of components) {
                    markers.push(
                        this.createMarker(
                            root,
                            node,
                            currentIndex,
                            batch.type,
                            component
                        )
                    );
                }
            }
        });

        return markers;
    }

    static measure(marker) {
        const geometry = marker.node.geometry;
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');

        marker.node.updateWorldMatrix(true, false);

        const indices = marker.indices.slice(0, 3);

        const points = indices.map(index =>
            new THREE.Vector3()
                .fromBufferAttribute(position, index)
                .applyMatrix4(marker.node.matrixWorld)
        );

        const coordinates = indices.map(index =>
            new THREE.Vector2().fromBufferAttribute(uv, index)
        );

        const edge1 = points[1].clone().sub(points[0]);
        const edge2 = points[2].clone().sub(points[0]);

        const uv1 = coordinates[1].clone().sub(coordinates[0]);
        const uv2 = coordinates[2].clone().sub(coordinates[0]);

        const determinant = uv1.x * uv2.y - uv1.y * uv2.x;

        if (Math.abs(determinant) < this.EPSILON ** 2) {
            throw new Error('Degenerate UV triangle: ' + marker.name);
        }

        const directionU = edge1.clone()
            .multiplyScalar(uv2.y)
            .addScaledVector(edge2, -uv1.y)
            .divideScalar(determinant);

        const directionV = edge2.clone()
            .multiplyScalar(uv1.x)
            .addScaledVector(edge1, -uv2.x)
            .divideScalar(determinant);

        const bounds = marker.uvBounds;

        return {
            width: directionU.length() * (bounds.maxU - bounds.minU),
            height: directionV.length() * (bounds.maxV - bounds.minV)
        };
    }
}
