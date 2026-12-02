import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

// Configuration
const CONFIG = {
    outputDirectory: resolve(import.meta.dirname, '../assets'),
    objectSize: 0.5,
    radialSegments: 64,
    verticalSegments: 32,
    material: {
        color: 0xe8e8e8,
        metalness: 0.1,
        roughness: 0.65
    },
    geometries: {
        // Platonic solids
        'tetraedre': { size: 0.5, color: 0xe74c3c },
        'cube': { size: 0.5, color: 0x3498db },
        'octaedre': { size: 0.5, color: 0x2ecc71 },
        'dodecaedre': { size: 0.5, color: 0x9b59b6 },
        'icosaedre': { size: 2, color: 0xf1c40f },

        // Round solids
        'sphere': { size: 0.5, color: 0xe67e22 },
        'cylindre': { size: 0.5, color: 0x1abc9c },
        'cone': { size: 0.5, color: 0xe84393 },
        'hemisphere': { size: 0.5, color: 0x6c5ce7 },
        'tronc-de-cone': { size: 0.5, color: 0x8e6e53 },

        // Prisms and pyramids
        'pave-droit': { size: 0.5, color: 0x2980b9 },
        'prisme-triangulaire': { size: 0.5, color: 0xd35400 },
        'prisme-hexagonal': { size: 0.5, color: 0x27ae60 },
        'pyramide-base-carree': { size: 0.5, color: 0xd4ac6e },
        'tronc-de-pyramide': { size: 0.5, color: 0xc0392b },

        // Archimedean solids
        'tetraedre-tronque': { size: 0.5, color: 0xa29bfe },
        'cube-tronque': { size: 0.5, color: 0x00cec9 },
        'cuboctaedre': { size: 0.5, color: 0xfdcb6e },
        'icosaedre-tronque': { size: 0.5, color: 0x636e72 },
        'rhombicuboctaedre': { size: 2, color: 0xb33771 },

        // Complex shapes and surfaces
        'tore': { size: 3, color: 0xff7675 },
        'ellipsoide': { size: 0.5, color: 0x74b9ff },
        'capsule': { size: 0.5, color: 0x55efc4 },
        'paraboloide': { size: 0.5, color: 0x7d3c98 },
        'hyperboloide': { size: 0.5, color: 0xb8e994 }
    }
};

// FileReader polyfill for Node.js
globalThis.FileReader ??= class {
    result = null;
    error = null;

    readAsArrayBuffer(blob) {
        blob.arrayBuffer().then(
            result => {
                this.result = result;
                this.onload?.({ target: this });
                this.onloadend?.({ target: this });
            },
            error => {
                this.error = error;
                this.onerror?.({ target: this });
                this.onloadend?.({ target: this });
            }
        );
    }
};

const exporter = new GLTFExporter();
const PHI = (1 + Math.sqrt(5)) / 2;
const SIGNS = [-1, 1];

// Geometry helpers
function vector(x, y, z) {
    return new THREE.Vector3(x, y, z);
}

function convex(vertices) {
    return new ConvexGeometry(vertices);
}

function restOnFace(geometry) {
    const normals = geometry.getAttribute('normal');
    const down = vector(0, -1, 0);
    const normal = new THREE.Vector3();
    const best = new THREE.Vector3();

    let bestDot = -Infinity;

    for (let i = 0; i < normals.count; i++) {
        normal.fromBufferAttribute(normals, i).normalize();

        const dot = normal.dot(down);

        if (dot > bestDot) {
            bestDot = dot;
            best.copy(normal);
        }
    }

    geometry.applyQuaternion(
        new THREE.Quaternion().setFromUnitVectors(best, down)
    );

    return geometry;
}

function normalizeGeometry(geometry, objectSize = CONFIG.objectSize) {
    if (!Number.isFinite(objectSize) || objectSize <= 0) {
        throw new Error(`Invalid object size: ${objectSize}`);
    }

    geometry.computeBoundingBox();

    const size = geometry.boundingBox.getSize(new THREE.Vector3());
    const scale = objectSize / Math.max(size.x, size.y, size.z);

    geometry.scale(scale, scale, scale);
    geometry.computeBoundingBox();

    const { min, max } = geometry.boundingBox;

    geometry.translate(
        -(min.x + max.x) / 2,
        -min.y,
        -(min.z + max.z) / 2
    );

    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    return geometry;
}

function getEdges(vertices) {
    let minDistance = Infinity;
    const edges = [];

    for (let i = 0; i < vertices.length; i++) {
        for (let j = i + 1; j < vertices.length; j++) {
            const distance = vertices[i].distanceTo(vertices[j]);

            if (distance > 0) {
                minDistance = Math.min(minDistance, distance);
            }
        }
    }

    const tolerance = minDistance * 1e-6;

    for (let i = 0; i < vertices.length; i++) {
        for (let j = i + 1; j < vertices.length; j++) {
            const distance = vertices[i].distanceTo(vertices[j]);

            if (Math.abs(distance - minDistance) < tolerance) {
                edges.push([vertices[i], vertices[j]]);
            }
        }
    }

    return edges;
}

function truncate(vertices, ratio) {
    const points = [];

    for (const [a, b] of getEdges(vertices)) {
        points.push(a.clone().lerp(b, ratio));
        points.push(b.clone().lerp(a, ratio));
    }

    return convex(points);
}

function rectify(vertices) {
    const points = getEdges(vertices).map(
        ([a, b]) => a.clone().lerp(b, 0.5)
    );

    return convex(points);
}

function polygonRing(sides, radius, height, rotation = 0) {
    return Array.from({ length: sides }, (_, i) => {
        const angle = i * Math.PI * 2 / sides + rotation;

        return vector(
            Math.cos(angle) * radius,
            height,
            Math.sin(angle) * radius
        );
    });
}

function createPrism(sides, radius, height) {
    return convex([
        ...polygonRing(sides, radius, -height / 2),
        ...polygonRing(sides, radius, height / 2)
    ]);
}

function createPyramid(sides, radius, height) {
    return convex([
        ...polygonRing(sides, radius, -height / 2, Math.PI / 4),
        vector(0, height / 2, 0)
    ]);
}

function createFrustum(sides, bottomRadius, topRadius, height) {
    return convex([
        ...polygonRing(sides, bottomRadius, -height / 2, Math.PI / 4),
        ...polygonRing(sides, topRadius, height / 2, Math.PI / 4)
    ]);
}

// Base polyhedron vertices
function tetrahedronVertices() {
    return [
        vector(1, 1, 1),
        vector(1, -1, -1),
        vector(-1, 1, -1),
        vector(-1, -1, 1)
    ];
}

function cubeVertices() {
    const vertices = [];

    for (const x of SIGNS) {
        for (const y of SIGNS) {
            for (const z of SIGNS) {
                vertices.push(vector(x, y, z));
            }
        }
    }

    return vertices;
}

function icosahedronVertices() {
    const vertices = [];

    for (const a of SIGNS) {
        for (const b of SIGNS) {
            vertices.push(vector(0, a, b * PHI));
            vertices.push(vector(a, b * PHI, 0));
            vertices.push(vector(a * PHI, 0, b));
        }
    }

    return vertices;
}

// Room 01 - Platonic solids
function createTetrahedron() {
    return restOnFace(convex(tetrahedronVertices()));
}

function createCube() {
    return new THREE.BoxGeometry(1, 1, 1);
}

function createOctahedron() {
    return restOnFace(new THREE.OctahedronGeometry(1, 0));
}

function createDodecahedron() {
    return restOnFace(new THREE.DodecahedronGeometry(1, 0));
}

function createIcosahedron() {
    return restOnFace(convex(icosahedronVertices()));
}

// Room 02 - Round solids
function createSphere() {
    return new THREE.SphereGeometry(
        1,
        CONFIG.radialSegments,
        CONFIG.verticalSegments
    );
}

function createCylinder() {
    return new THREE.CylinderGeometry(
        0.6,
        0.6,
        1.5,
        CONFIG.radialSegments
    );
}

function createCone() {
    return new THREE.ConeGeometry(
        0.75,
        1.5,
        CONFIG.radialSegments
    );
}

function createHemisphere() {
    const dome = new THREE.SphereGeometry(
        1,
        CONFIG.radialSegments,
        CONFIG.verticalSegments,
        0,
        Math.PI * 2,
        0,
        Math.PI / 2
    );

    const base = new THREE.CircleGeometry(
        1,
        CONFIG.radialSegments
    );

    base.rotateX(Math.PI / 2);

    const geometry = mergeGeometries([dome, base]);

    dome.dispose();
    base.dispose();

    return geometry;
}

function createTruncatedCone() {
    return new THREE.CylinderGeometry(
        0.4,
        0.8,
        1.2,
        CONFIG.radialSegments
    );
}

// Room 03 - Prisms and pyramids
function createCuboid() {
    return new THREE.BoxGeometry(1.6, 1, 0.8);
}

function createTriangularPrism() {
    return createPrism(3, 0.8, 1.4);
}

function createHexagonalPrism() {
    return createPrism(6, 0.7, 1.4);
}

function createSquarePyramid() {
    return createPyramid(4, 1, 1.5);
}

function createTruncatedPyramid() {
    return createFrustum(4, 1, 0.5, 1.2);
}

// Room 04 - Archimedean solids
function createTruncatedTetrahedron() {
    return restOnFace(truncate(tetrahedronVertices(), 1 / 3));
}

function createTruncatedCube() {
    const ratio = 1 / (2 + Math.sqrt(2));

    return restOnFace(truncate(cubeVertices(), ratio));
}

function createCuboctahedron() {
    return restOnFace(rectify(cubeVertices()));
}

function createTruncatedIcosahedron() {
    return restOnFace(truncate(icosahedronVertices(), 1 / 3));
}

function createRhombicuboctahedron() {
    const vertices = [];
    const offset = 1 + Math.sqrt(2);

    for (const x of SIGNS) {
        for (const y of SIGNS) {
            for (const z of SIGNS) {
                vertices.push(vector(x * offset, y, z));
                vertices.push(vector(x, y * offset, z));
                vertices.push(vector(x, y, z * offset));
            }
        }
    }

    return restOnFace(convex(vertices));
}

// Room 05 - Complex shapes and surfaces
function createTorus() {
    const geometry = new THREE.TorusGeometry(
        0.75,
        0.2,
        CONFIG.verticalSegments,
        CONFIG.radialSegments
    );

    geometry.rotateX(Math.PI / 2);

    return geometry;
}

function createEllipsoid() {
    const geometry = new THREE.SphereGeometry(
        1,
        CONFIG.radialSegments,
        CONFIG.verticalSegments
    );

    geometry.scale(1.4, 0.85, 0.65);

    return geometry;
}

function createCapsule() {
    return new THREE.CapsuleGeometry(
        0.5,
        1,
        CONFIG.verticalSegments,
        CONFIG.radialSegments
    );
}

function createParaboloid() {
    const points = [];
    const radius = 1;
    const height = 1.2;

    for (let i = 0; i <= CONFIG.verticalSegments; i++) {
        const t = i / CONFIG.verticalSegments;
        const r = t * radius;
        const y = height * t * t;

        points.push(new THREE.Vector2(r, y));
    }

    return new THREE.LatheGeometry(
        points,
        CONFIG.radialSegments
    );
}

function createHyperboloid() {
    const points = [];
    const radius = 0.45;
    const height = 2;
    const curvature = 0.65;

    for (let i = 0; i <= CONFIG.verticalSegments; i++) {
        const t = i / CONFIG.verticalSegments;
        const y = (t - 0.5) * height;

        const r = radius * Math.sqrt(
            1 + Math.pow(y / curvature, 2)
        );

        points.push(new THREE.Vector2(r, y));
    }

    return new THREE.LatheGeometry(
        points,
        CONFIG.radialSegments
    );
}

// Museum collections
const COLLECTIONS = [
    {
        directory: '01-solides-de-platon',
        objects: [
            { name: 'tetraedre', create: createTetrahedron },
            { name: 'cube', create: createCube },
            { name: 'octaedre', create: createOctahedron },
            { name: 'dodecaedre', create: createDodecahedron },
            { name: 'icosaedre', create: createIcosahedron }
        ]
    },
    {
        directory: '02-corps-ronds',
        objects: [
            { name: 'sphere', create: createSphere },
            { name: 'cylindre', create: createCylinder },
            { name: 'cone', create: createCone },
            { name: 'hemisphere', create: createHemisphere },
            { name: 'tronc-de-cone', create: createTruncatedCone }
        ]
    },
    {
        directory: '03-prismes-et-pyramides',
        objects: [
            { name: 'pave-droit', create: createCuboid },
            { name: 'prisme-triangulaire', create: createTriangularPrism },
            { name: 'prisme-hexagonal', create: createHexagonalPrism },
            { name: 'pyramide-base-carree', create: createSquarePyramid },
            { name: 'tronc-de-pyramide', create: createTruncatedPyramid }
        ]
    },
    {
        directory: '04-solides-archimede',
        objects: [
            { name: 'tetraedre-tronque', create: createTruncatedTetrahedron },
            { name: 'cube-tronque', create: createTruncatedCube },
            { name: 'cuboctaedre', create: createCuboctahedron },
            { name: 'icosaedre-tronque', create: createTruncatedIcosahedron },
            { name: 'rhombicuboctaedre', create: createRhombicuboctahedron }
        ]
    },
    {
        directory: '05-formes-complexes',
        objects: [
            { name: 'tore', create: createTorus },
            { name: 'ellipsoide', create: createEllipsoid },
            { name: 'capsule', create: createCapsule },
            {
                name: 'paraboloide',
                create: createParaboloid,
                doubleSided: true
            },
            {
                name: 'hyperboloide',
                create: createHyperboloid,
                doubleSided: true
            }
        ]
    }
];

// GLB export
async function exportObject(directory, object) {
    const settings = CONFIG.geometries[object.name] ?? {};

    const geometry = normalizeGeometry(
        object.create(),
        settings.size ?? CONFIG.objectSize
    );

    const material = new THREE.MeshStandardMaterial({
        ...CONFIG.material,
        color: settings.color ?? CONFIG.material.color,
        side: object.doubleSided
            ? THREE.DoubleSide
            : THREE.FrontSide
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = object.name;

    const scene = new THREE.Scene();
    scene.name = object.name;
    scene.add(mesh);

    try {
        const glb = await exporter.parseAsync(scene, {
            binary: true,
            onlyVisible: true
        });

        const filename = join(directory, `artwork-${object.name}.glb`);
        const buffer = Buffer.from(glb);

        await writeFile(filename, buffer);

        console.log(
            `[OK] ${filename} (${(buffer.length / 1024).toFixed(2)} KB)`
        );
    } finally {
        geometry.dispose();
        material.dispose();
    }
}

// Entry point
async function main() {
    let count = 0;

    await mkdir(CONFIG.outputDirectory, { recursive: true });

    for (const collection of COLLECTIONS) {
        for (const object of collection.objects) {
            await exportObject(CONFIG.outputDirectory, object);
            count++;
        }
    }

    console.log(`\nSuccessfully generated ${count} GLB models.`);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});