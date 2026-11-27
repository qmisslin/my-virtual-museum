import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { MuseumLoader } from './loader.js';

export class MuseumPlayer {
    static HEIGHT = 1.65;
    static SPEED = 3;
    static SPRINT_MULTIPLIER = 1.75;
    static MOUSE_SENSITIVITY = 0.8;
    static GROUND_LEVEL = 0;
    static SPAWN_POSITION = [0, 0, 0];
    static SPAWN_YAW = 0;

    constructor() {
        this.canvas = document.getElementById('scene');
        this.overlay = document.getElementById('overlay');
        this.startButton = document.getElementById('start');
        this.status = document.getElementById('status');

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);

        this.camera = new THREE.PerspectiveCamera(
            75,
            1,
            0.05,
            250
        );

        this.controls = new PointerLockControls(
            this.camera,
            this.canvas
        );

        this.controls.pointerSpeed = MuseumPlayer.MOUSE_SENSITIVITY;
        this.controls.minPolarAngle = 0.01;
        this.controls.maxPolarAngle = Math.PI - 0.01;

        this.loader = new MuseumLoader(
            this.canvas,
            this.scene
        );

        this.keys = new Set();
        this.direction = new THREE.Vector2();
        this.loaded = false;

        this.resetPosition();
        this.attachEvents();
    }

    async start() {
        try {
            this.status.textContent = 'Loading museum...';

            await this.loader.load('./museum.glb', (progress) => {
                const percentage = Math.round(progress * 100);

                this.status.textContent = `Loading museum... ${percentage}%`;
            });

            this.loaded = true;

            this.status.textContent = 'Museum ready';
            this.startButton.disabled = false;

            this.loader.start(
                this.camera,
                (delta) => this.update(delta)
            );
        } catch (error) {
            this.status.textContent = `Error: ${error.message}`;

            console.error(error);
        }
    }

    resetPosition() {
        this.camera.position.fromArray(
            MuseumPlayer.SPAWN_POSITION
        );

        this.camera.position.y =
            MuseumPlayer.GROUND_LEVEL + MuseumPlayer.HEIGHT;

        this.camera.rotation.set(
            0,
            MuseumPlayer.SPAWN_YAW,
            0,
            'YXZ'
        );

        this.camera.updateMatrixWorld(true);
    }

    attachEvents() {
        this.startButton.addEventListener('click', () => {
            if (!this.loaded) return;

            this.controls.lock();
        });

        this.controls.addEventListener('lock', () => {
            this.keys.clear();
            this.overlay.hidden = true;
        });

        this.controls.addEventListener('unlock', () => {
            this.keys.clear();
            this.overlay.hidden = false;
            this.status.textContent = 'Paused';
            this.startButton.textContent = 'Resume';
        });

        window.addEventListener('keydown', (event) => {
            if (!this.controls.isLocked) return;

            const key = event.key.toLowerCase();

            this.keys.add(key);

            if (this.isMovementKey(key)) {
                event.preventDefault();
            }
        });

        window.addEventListener('keyup', (event) => {
            this.keys.delete(event.key.toLowerCase());
        });

        window.addEventListener('blur', () => {
            this.keys.clear();
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                this.keys.clear();
            }
        });

        document.addEventListener('pointerlockerror', () => {
            this.status.textContent = 'Unable to capture mouse';
            this.overlay.hidden = false;
        });
    }

    isMovementKey(key) {
        return [
            'z',
            'q',
            's',
            'd',
            'w',
            'a',
            'arrowup',
            'arrowdown',
            'arrowleft',
            'arrowright',
            'shift'
        ].includes(key);
    }

    isPressed(...keys) {
        return keys.some((key) => this.keys.has(key));
    }

    update(delta) {
        if (!this.loaded || !this.controls.isLocked) {
            return;
        }

        const forward = Number(
            this.isPressed('z', 'w', 'arrowup')
        );

        const backward = Number(
            this.isPressed('s', 'arrowdown')
        );

        const left = Number(
            this.isPressed('q', 'a', 'arrowleft')
        );

        const right = Number(
            this.isPressed('d', 'arrowright')
        );

        this.direction.set(
            right - left,
            forward - backward
        );

        if (this.direction.lengthSq() > 0) {
            this.direction.normalize();
        }

        const speed = MuseumPlayer.SPEED *
            (this.isPressed('shift')
                ? MuseumPlayer.SPRINT_MULTIPLIER
                : 1);

        const distance = speed * delta;

        this.controls.moveRight(
            this.direction.x * distance
        );

        this.controls.moveForward(
            this.direction.y * distance
        );

        this.camera.position.y =
            MuseumPlayer.GROUND_LEVEL + MuseumPlayer.HEIGHT;
    }
}

new MuseumPlayer().start();