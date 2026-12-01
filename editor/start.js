import * as THREE from 'three';

export class EditorStart extends THREE.Mesh {
    static HEIGHT = 2;
    static WIDTH = 0.8;
    static DEPTH = 1;

    static COLOR = 0x397ab8;

    static DEFAULT_POSITION = [0, 0, 0];
    static DEFAULT_YAW = 0;

    constructor() {
        super(
            EditorStart.createGeometry(),
            new THREE.MeshBasicMaterial({
                color: EditorStart.COLOR,
                toneMapped: false
            })
        );

        this.name = 'Start';

        this.userData.isMuseumStart = true;

        this.castShadow = false;
        this.receiveShadow = false;

        this.rotation.order = 'YXZ';

        this.reset();
    }

    static createGeometry() {
        const halfWidth = this.WIDTH / 2;

        const front = this.DEPTH * 2 / 3;
        const back = -this.DEPTH / 3;

        const shape = new THREE.Shape();

        shape.moveTo(-halfWidth, back);
        shape.lineTo(halfWidth, back);
        shape.lineTo(0, front);
        shape.closePath();

        const geometry = new THREE.ExtrudeGeometry(
            shape,
            {
                depth: this.HEIGHT,
                bevelEnabled: false,
                steps: 1
            }
        );

        // Extrude vertically and orient the apex toward local -Z.

        geometry.rotateX(-Math.PI / 2);

        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        return geometry;
    }

    reset() {
        this.position.fromArray(
            EditorStart.DEFAULT_POSITION
        );

        this.rotation.set(
            0,
            EditorStart.DEFAULT_YAW,
            0,
            'YXZ'
        );

        this.scale.setScalar(1);

        this.updateMatrixWorld(true);
    }

    restore(data) {
        this.reset();

        if (!data) return;

        if (
            Array.isArray(data.position) &&
            data.position.length === 3 &&
            data.position.every(Number.isFinite)
        ) {
            this.position.set(
                data.position[0],
                0,
                data.position[2]
            );
        }

        if (Number.isFinite(data.yaw)) {
            this.rotation.set(
                0,
                data.yaw,
                0,
                'YXZ'
            );
        }

        this.updateMatrixWorld(true);
    }

    serialize() {
        return {
            position: [
                this.position.x,
                0,
                this.position.z
            ],

            yaw: this.rotation.y
        };
    }
}
