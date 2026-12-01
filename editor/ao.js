import * as THREE from 'three';
import { BakeMaterialPolicy } from './bake-material-policy.js';

export class AmbientOcclusionBaker {
    static ENABLED = true;
    static VOXEL_SIZE = 0.05;
    static RADIUS = 0.45;
    static STRENGTH = 0.55;
    static SAMPLES = 16;
    static STEPS = 8;
    static NORMAL_BIAS = 1.75;
    static MAX_VOXELS = 16 * 1024 * 1024;
    static MAX_DIMENSION = 512;

    constructor(texture, origin, dimensions, voxelSize) {
        this.texture = texture;
        this.origin = origin;
        this.dimensions = dimensions;
        this.voxelSize = voxelSize;

        this.extent = dimensions.clone().multiplyScalar(voxelSize);
    }

    static isOccluder(material) {
        if (
            !material ||
            !material.visible ||
            !BakeMaterialPolicy.usesAO(material)
        ) {
            return false;
        }

        const name = (material.name || '').trim().toLowerCase();

        return (
            !material.userData?.museumGlass &&
            !/^glass(?:-border)?(?:\.|$)/.test(name) &&
            !material.transparent &&
            !(material.transmission > 0) &&
            (material.opacity ?? 1) >= 0.999
        );
    }

    static collectMeshes(editor) {
        const meshes = [];
        const bounds = new THREE.Box3();
        const box = new THREE.Box3();

        for (const instance of editor.instances) {
            instance.updateWorldMatrix(true, true);

            editor.filters.traverseExport(instance, (node) => {
                if (!node.isMesh || node.userData.isLightPath) return;

                const geometry = node.geometry;
                const position = geometry.getAttribute('position');

                if (!position) return;

                const count = geometry.index
                    ? geometry.index.count
                    : position.count;

                const original = editor.filters.getMaterial(node);

                const ranges = Array.isArray(original)
                    ? geometry.groups.filter((group) =>
                        this.isOccluder(original[group.materialIndex])
                    )
                    : this.isOccluder(original)
                        ? [{ start: 0, count }]
                        : [];

                if (!ranges.length) return;

                if (!geometry.boundingBox) {
                    geometry.computeBoundingBox();
                }

                box.copy(geometry.boundingBox);
                box.applyMatrix4(node.matrixWorld);

                bounds.union(box);

                meshes.push({
                    geometry,
                    matrix: node.matrixWorld.clone(),
                    ranges
                });
            });
        }

        return { meshes, bounds };
    }

    static createGrid(bounds, renderer) {
        const gl = renderer.getContext();

        const maxDimension = Math.min(
            this.MAX_DIMENSION,
            gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)
        );

        const size = bounds.getSize(new THREE.Vector3());

        let voxelSize = this.VOXEL_SIZE;

        const dimensions = new THREE.Vector3();

        while (true) {
            dimensions.set(
                Math.ceil(size.x / voxelSize) + 4,
                Math.ceil(size.y / voxelSize) + 4,
                Math.ceil(size.z / voxelSize) + 4
            );

            const count =
                dimensions.x *
                dimensions.y *
                dimensions.z;

            if (
                count <= this.MAX_VOXELS &&
                dimensions.x <= maxDimension &&
                dimensions.y <= maxDimension &&
                dimensions.z <= maxDimension
            ) {
                break;
            }

            voxelSize *= 1.1;
        }

        const origin = bounds.min.clone().addScalar(-voxelSize * 2);

        const data = new Uint8Array(
            dimensions.x *
            dimensions.y *
            dimensions.z
        );

        return {
            origin,
            dimensions,
            voxelSize,
            data
        };
    }

    static voxelize(meshes, grid) {
        const {
            origin,
            dimensions,
            voxelSize,
            data
        } = grid;

        const nx = dimensions.x;
        const ny = dimensions.y;
        const nz = dimensions.z;

        const triangle = new THREE.Triangle();
        const triangleBounds = new THREE.Box3();
        const cellBounds = new THREE.Box3();

        const epsilon = voxelSize * 0.0001;

        const getIndex = (x, y, z) =>
            x + y * nx + z * nx * ny;

        const visit = (x0, y0, z0, x1, y1, z1) => {
            const dx = x1 - x0;
            const dy = y1 - y0;
            const dz = z1 - z0;

            const single = dx === 0 && dy === 0 && dz === 0;

            if (single && data[getIndex(x0, y0, z0)]) {
                return;
            }

            cellBounds.min.set(
                origin.x + x0 * voxelSize,
                origin.y + y0 * voxelSize,
                origin.z + z0 * voxelSize
            );

            cellBounds.max.set(
                origin.x + (x1 + 1) * voxelSize,
                origin.y + (y1 + 1) * voxelSize,
                origin.z + (z1 + 1) * voxelSize
            );

            cellBounds.expandByScalar(epsilon);

            if (!cellBounds.intersectsTriangle(triangle)) {
                return;
            }

            if (single) {
                data[getIndex(x0, y0, z0)] = 255;

                return;
            }

            if (dx >= dy && dx >= dz) {
                const middle = Math.floor((x0 + x1) / 2);

                visit(x0, y0, z0, middle, y1, z1);
                visit(middle + 1, y0, z0, x1, y1, z1);
            } else if (dy >= dz) {
                const middle = Math.floor((y0 + y1) / 2);

                visit(x0, y0, z0, x1, middle, z1);
                visit(x0, middle + 1, z0, x1, y1, z1);
            } else {
                const middle = Math.floor((z0 + z1) / 2);

                visit(x0, y0, z0, x1, y1, middle);
                visit(x0, y0, middle + 1, x1, y1, z1);
            }
        };

        const rasterizeTriangle = () => {
            triangleBounds.makeEmpty();

            triangleBounds.expandByPoint(triangle.a);
            triangleBounds.expandByPoint(triangle.b);
            triangleBounds.expandByPoint(triangle.c);

            const min = triangleBounds.min;
            const max = triangleBounds.max;

            const x0 = THREE.MathUtils.clamp(
                Math.floor((min.x - origin.x - epsilon) / voxelSize),
                0,
                nx - 1
            );

            const y0 = THREE.MathUtils.clamp(
                Math.floor((min.y - origin.y - epsilon) / voxelSize),
                0,
                ny - 1
            );

            const z0 = THREE.MathUtils.clamp(
                Math.floor((min.z - origin.z - epsilon) / voxelSize),
                0,
                nz - 1
            );

            const x1 = THREE.MathUtils.clamp(
                Math.floor((max.x - origin.x + epsilon) / voxelSize),
                0,
                nx - 1
            );

            const y1 = THREE.MathUtils.clamp(
                Math.floor((max.y - origin.y + epsilon) / voxelSize),
                0,
                ny - 1
            );

            const z1 = THREE.MathUtils.clamp(
                Math.floor((max.z - origin.z + epsilon) / voxelSize),
                0,
                nz - 1
            );

            visit(x0, y0, z0, x1, y1, z1);
        };

        let triangleCount = 0;

        for (const { geometry, matrix, ranges } of meshes) {
            const position = geometry.getAttribute('position');
            const index = geometry.index;

            const count = index ? index.count : position.count;

            const drawStart = geometry.drawRange.start;
            const drawEnd = drawStart + geometry.drawRange.count;

            for (const range of ranges) {
                const start = Math.max(range.start, drawStart);

                const end = Math.min(
                    range.start + range.count,
                    drawEnd,
                    count
                );

                for (let i = start; i + 2 < end; i += 3) {
                    const a = index ? index.getX(i) : i;
                    const b = index ? index.getX(i + 1) : i + 1;
                    const c = index ? index.getX(i + 2) : i + 2;

                    triangle.a.fromBufferAttribute(position, a);
                    triangle.b.fromBufferAttribute(position, b);
                    triangle.c.fromBufferAttribute(position, c);

                    triangle.a.applyMatrix4(matrix);
                    triangle.b.applyMatrix4(matrix);
                    triangle.c.applyMatrix4(matrix);

                    rasterizeTriangle();

                    triangleCount++;
                }
            }
        }

        return triangleCount;
    }

    static build(editor, renderer) {
        if (!this.ENABLED || this.STRENGTH <= 0) {
            return null;
        }

        const started = performance.now();

        const { meshes, bounds } = this.collectMeshes(editor);

        if (!meshes.length || bounds.isEmpty()) {
            return null;
        }

        const grid = this.createGrid(bounds, renderer);

        if (grid.voxelSize * this.NORMAL_BIAS >= this.RADIUS) {
            console.warn(
                '[Museum AO] Voxel resolution is insufficient for the configured radius'
            );

            return null;
        }

        const triangleCount = this.voxelize(meshes, grid);

        const texture = new THREE.Data3DTexture(
            grid.data,
            grid.dimensions.x,
            grid.dimensions.y,
            grid.dimensions.z
        );

        texture.name = 'MuseumAmbientOcclusionVolume';
        texture.format = THREE.RedFormat;
        texture.type = THREE.UnsignedByteType;
        texture.colorSpace = THREE.NoColorSpace;

        texture.minFilter = THREE.NearestFilter;
        texture.magFilter = THREE.NearestFilter;

        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.wrapR = THREE.ClampToEdgeWrapping;

        texture.generateMipmaps = false;
        texture.unpackAlignment = 1;
        texture.needsUpdate = true;

        console.info('[Museum AO] Volume generated', {
            dimensions: grid.dimensions.toArray(),
            voxelSize: grid.voxelSize,
            triangles: triangleCount,
            memoryMB: grid.data.byteLength / (1024 * 1024),
            durationMS: Math.round(performance.now() - started)
        });

        return new this(
            texture,
            grid.origin,
            grid.dimensions,
            grid.voxelSize
        );
    }

    apply(material) {
        if (
            !material.isMeshStandardMaterial ||
            !BakeMaterialPolicy.usesAO(material)
        ) {
            return;
        }

        const volume = this;

        const previousCompile = material.onBeforeCompile;
        const previousCacheKey = material.customProgramCacheKey.bind(material);

        material.customProgramCacheKey = () =>
            `${previousCacheKey()}-museum-ao-${AmbientOcclusionBaker.SAMPLES}-${AmbientOcclusionBaker.STEPS}`;

        material.onBeforeCompile = function(shader, renderer) {
            previousCompile.call(this, shader, renderer);

            shader.uniforms.uMuseumAoVolume = {
                value: volume.texture
            };

            shader.uniforms.uMuseumAoOrigin = {
                value: volume.origin
            };

            shader.uniforms.uMuseumAoExtent = {
                value: volume.extent
            };

            shader.uniforms.uMuseumAoVoxelSize = {
                value: volume.voxelSize
            };

            shader.uniforms.uMuseumAoRadius = {
                value: AmbientOcclusionBaker.RADIUS
            };

            shader.uniforms.uMuseumAoStrength = {
                value: AmbientOcclusionBaker.STRENGTH
            };

            shader.uniforms.uMuseumAoBias = {
                value: AmbientOcclusionBaker.NORMAL_BIAS
            };

            shader.vertexShader = `
                varying vec3 vMuseumAoWorldPosition;
            ` + shader.vertexShader;

            shader.vertexShader = shader.vertexShader.replace(
                '#include <project_vertex>',
                `
                    #include <project_vertex>

                    vMuseumAoWorldPosition = (
                        modelMatrix * vec4(transformed, 1.0)
                    ).xyz;
                `
            );

            shader.fragmentShader = `
                varying vec3 vMuseumAoWorldPosition;

                uniform highp sampler3D uMuseumAoVolume;

                uniform vec3 uMuseumAoOrigin;
                uniform vec3 uMuseumAoExtent;

                uniform float uMuseumAoVoxelSize;
                uniform float uMuseumAoRadius;
                uniform float uMuseumAoStrength;
                uniform float uMuseumAoBias;

                #define MUSEUM_AO_SAMPLES ${AmbientOcclusionBaker.SAMPLES}
                #define MUSEUM_AO_STEPS ${AmbientOcclusionBaker.STEPS}

                float museumAoOccupancy(vec3 position) {
                    vec3 uvw = (
                        position - uMuseumAoOrigin
                    ) / uMuseumAoExtent;

                    if (
                        any(lessThan(uvw, vec3(0.0))) ||
                        any(greaterThanEqual(uvw, vec3(1.0)))
                    ) {
                        return 0.0;
                    }

                    return texture(uMuseumAoVolume, uvw).r;
                }

                float museumAmbientOcclusion(
                    vec3 position,
                    vec3 normal
                ) {
                    vec3 axis = abs(normal.y) < 0.99
                        ? vec3(0.0, 1.0, 0.0)
                        : vec3(1.0, 0.0, 0.0);

                    vec3 tangent = normalize(cross(axis, normal));
                    vec3 bitangent = cross(normal, tangent);

                    float bias =
                        uMuseumAoVoxelSize * uMuseumAoBias;

                    float travel = uMuseumAoRadius - bias;

                    if (travel <= 0.0) {
                        return 1.0;
                    }

                    vec3 origin = position + normal * bias;

                    int steps = int(clamp(
                        ceil(travel / uMuseumAoVoxelSize),
                        1.0,
                        float(MUSEUM_AO_STEPS)
                    ));

                    float occlusion = 0.0;

                    for (int i = 0; i < MUSEUM_AO_SAMPLES; i++) {
                        float sampleIndex = float(i) + 0.5;

                        float u = sampleIndex /
                            float(MUSEUM_AO_SAMPLES);

                        float angle = sampleIndex * 2.39996323;

                        float radial = sqrt(u);
                        float height = sqrt(1.0 - u);

                        vec3 direction = normalize(
                            tangent * cos(angle) * radial +
                            bitangent * sin(angle) * radial +
                            normal * height
                        );

                        for (int j = 0; j < MUSEUM_AO_STEPS; j++) {
                            if (j >= steps) {
                                break;
                            }

                            float distance = travel *
                                (float(j) + 1.0) /
                                float(steps);

                            vec3 samplePosition =
                                origin + direction * distance;

                            if (
                                museumAoOccupancy(samplePosition) > 0.5
                            ) {
                                float hitDistance = length(
                                    samplePosition - position
                                );

                                float weight = 1.0 - smoothstep(
                                    uMuseumAoRadius * 0.2,
                                    uMuseumAoRadius,
                                    hitDistance
                                );

                                occlusion += weight;

                                break;
                            }
                        }
                    }

                    occlusion /= float(MUSEUM_AO_SAMPLES);

                    return clamp(
                        1.0 - occlusion * uMuseumAoStrength,
                        0.0,
                        1.0
                    );
                }
            ` + shader.fragmentShader;

            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <aomap_fragment>',
                `
                    #include <aomap_fragment>

                    vec3 museumWorldNormal = normalize(
                        nonPerturbedNormal * mat3(viewMatrix)
                    );

                    float museumAO = museumAmbientOcclusion(
                        vMuseumAoWorldPosition,
                        museumWorldNormal
                    );

                    reflectedLight.indirectDiffuse *= museumAO;
                `
            );
        };

        material.needsUpdate = true;
    }

    dispose() {
        this.texture.dispose();
    }
}
