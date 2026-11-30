import * as THREE from 'three';
import { TemplateAtlas } from './template-atlas.js';

export class MuseumOutput {
    constructor(geometry) {
        this.geometry = geometry;
    }

    createRegularMesh(part, entry, placement) {
        const mesh = new THREE.Mesh(
            part.geometry,
            part.material
        );

        mesh.name =
            `${entry.module.id}/${part.name}`;

        entry.matrix.decompose(
            mesh.position,
            mesh.quaternion,
            mesh.scale
        );

        mesh.userData.assetId =
            entry.instance.userData.assetId;

        mesh.userData.instanceId =
            entry.instance.userData.instanceId;

        if (part.lightmapped && placement) {
            mesh.userData.museumLightmapPage =
                placement.page;

            mesh.userData.lightmapScale =
                placement.scale;

            mesh.userData.lightmapOffset =
                placement.offset;
        }

        return mesh;
    }


    createMarkerMesh(part, entry, placement, cache, atlas) {
        const marker = this.geometry.editor.markers.get(
            entry.instance,
            part.markerKey
        );

        if (!marker) {
            throw new Error('Missing marker: ' + part.markerKey);
        }

        const mesh = this.createRegularMesh(part, entry, placement);

        mesh.userData.museumMarker =
            this.geometry.editor.markers.serializeMarker(marker, atlas);

        mesh.name = marker.name;

        if (marker.type === 'template') {
            const rectangle = atlas.get(marker.id);

            if (!rectangle) {
                throw new Error('Missing template placement: ' + marker.name);
            }

            mesh.geometry = TemplateAtlas.transformGeometry(
                part.geometry,
                rectangle
            );

            cache.geometries.add(mesh.geometry);
        }

        return mesh;
    }

    createInstancedMesh(part, entries, page, cache) {

        const mesh = new THREE.InstancedMesh(
            part.geometry,
            part.material,
            entries.length
        );

        mesh.name =
            `${entries[0].entry.module.id}/${part.name}/page-${page}`;

        const scales = new Float32Array(
            entries.length * 2
        );

        const offsets = new Float32Array(
            entries.length * 2
        );

        for (let i = 0; i < entries.length; i++) {
            const { entry, placement } = entries[i];

            mesh.setMatrixAt(
                i,
                entry.matrix
            );

            if (part.lightmapped && placement) {
                scales.set(
                    placement.scale,
                    i * 2
                );

                offsets.set(
                    placement.offset,
                    i * 2
                );
            }
        }

        mesh.instanceMatrix.needsUpdate = true;

        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();

        if (part.lightmapped) {
            mesh.userData.museumLightmapPage = page;

            cache.instanceAttributes.set(mesh, {
                scales,
                offsets
            });
        }

        return mesh;
    }

    buildOutput(cache, placements, manifest, atlas) {
        const output = new THREE.Group();

        output.name = 'My Virtual Museum';
        output.userData.museum = manifest;

        let regularCount = 0;
        let batchCount = 0;
        let instancedCount = 0;

        for (const module of cache.modules.values()) {
            for (const part of module.parts) {
                const batches = new Map();

                for (const entry of module.instances) {
                    const placement = placements.get(
                        entry.instance
                    );

                    if (part.lightmapped && !placement) {
                        throw new Error(
                            `Missing lightmap placement: ${module.id}`
                        );
                    }


                    if (part.markerKey) {
                        output.add(
                            this.createMarkerMesh(
                                part,
                                entry,
                                placement,
                                cache,
                                atlas
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    if (!this.geometry.canInstance(part.material, entry.matrix)) {

                        output.add(
                            this.createRegularMesh(
                                part,
                                entry,
                                placement
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    const page = part.lightmapped
                        ? placement.page
                        : -1;

                    if (!batches.has(page)) {
                        batches.set(page, []);
                    }

                    batches.get(page).push({
                        entry,
                        placement
                    });
                }

                for (const [page, entries] of batches) {
                    if (entries.length === 1) {
                        const { entry, placement } = entries[0];

                        output.add(
                            this.createRegularMesh(
                                part,
                                entry,
                                placement
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    output.add(
                        this.createInstancedMesh(
                            part,
                            entries,
                            page,
                            cache
                        )
                    );

                    batchCount++;
                    instancedCount += entries.length;
                }
            }
        }

        console.info('[Museum] Export geometry statistics', {
            uniqueModules: cache.modules.size,
            uniqueGeometries: cache.geometries.size,
            sharedMaterials: cache.materials.size,
            regularMeshes: regularCount,
            instancedBatches: batchCount,
            instancedMeshes: instancedCount
        });

        return output;
    }

}
