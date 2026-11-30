import { MarkerGeometry } from './marker-geometry.js';

export class TemplateAtlas {
    static SIZE = 4096;
    static PADDING_RATIO = 0.003;
    static INFO_SIZE = 2;
    static NAMESPACE = 'http://www.w3.org/2000/svg';

    static pack(entries, size, padding) {
        const placements = new Map();

        let x = 0;
        let y = 0;
        let rowHeight = 0;

        for (const entry of entries) {
            const width = entry.width + padding * 2;
            const height = entry.height + padding * 2;

            if (width > size || height > size) return null;

            if (x + width > size) {
                x = 0;
                y += rowHeight;
                rowHeight = 0;
            }

            if (y + height > size) return null;

            placements.set(entry.marker.id, {
                marker: entry.marker,
                x: (x + padding) / size,
                y: (y + padding) / size,
                width: entry.width / size,
                height: entry.height / size
            });

            x += width;
            rowHeight = Math.max(rowHeight, height);
        }

        return placements;
    }

    static layout(markers) {
        if (!markers.length) return new Map();

        const entries = markers.map(marker => ({
            marker,

            ...(marker.type === 'info'
                ? {
                    width: this.INFO_SIZE,
                    height: this.INFO_SIZE
                }
                : MarkerGeometry.measure(marker)
            )
        }));

        entries.sort((a, b) =>
            b.height - a.height ||
            b.width - a.width ||
            a.marker.id.localeCompare(b.marker.id)
        );

        let maximum = 0;

        for (const entry of entries) {
            if (
                !Number.isFinite(entry.width) ||
                !Number.isFinite(entry.height) ||
                entry.width <= 0 ||
                entry.height <= 0
            ) {
                throw new Error(
                    'Invalid template dimensions: ' + entry.marker.name
                );
            }

            maximum = Math.max(maximum, entry.width, entry.height);
        }

        const padding = maximum * this.PADDING_RATIO;

        const area = entries.reduce(
            (sum, entry) =>
                sum +
                (entry.width + padding * 2) *
                (entry.height + padding * 2),
            0
        );

        let size = Math.max(
            maximum + padding * 2,
            Math.sqrt(area)
        );

        while (true) {
            const result = this.pack(entries, size, padding);

            if (result) return result;

            size *= 1.08;
        }
    }

    static transformGeometry(geometry, rectangle) {
        const result = geometry.clone();
        const uv = result.getAttribute('uv');

        if (!uv) {
            result.dispose();
            throw new Error('Missing template UV0');
        }

        const bounds = rectangle.marker.uvBounds;

        const width = bounds.maxU - bounds.minU;
        const height = bounds.maxV - bounds.minV;

        for (let i = 0; i < uv.count; i++) {
            const u = (uv.getX(i) - bounds.minU) / width;
            const v = (uv.getY(i) - bounds.minV) / height;

            uv.setXY(
                i,
                rectangle.x + u * rectangle.width,
                rectangle.y + v * rectangle.height
            );
        }

        uv.needsUpdate = true;

        return result;
    }

    static element(name, attributes = {}) {
        const element = document.createElementNS(
            this.NAMESPACE,
            name
        );

        for (const [key, value] of Object.entries(attributes)) {
            element.setAttribute(key, String(value));
        }

        return element;
    }


    static getCommonFontSize(layout) {
        if (!layout.size) return 0;

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');

        const referenceSize = 100;

        context.font = referenceSize + 'px sans-serif';

        let fontSize = Infinity;

        for (const rectangle of layout.values()) {
            const width = rectangle.width * this.SIZE;
            const height = rectangle.height * this.SIZE;

            const textWidth = Math.max(
                1,
                context.measureText(rectangle.marker.name).width
            );

            const horizontalLimit =
                width * 0.85 * referenceSize / textWidth;

            const verticalLimit = height * 0.3;

            fontSize = Math.min(
                fontSize,
                horizontalLimit,
                verticalLimit
            );
        }

        return fontSize;
    }

    static svg(layout) {
        const size = this.SIZE;

        const svg = this.element('svg', {
            width: size,
            height: size,
            viewBox: '0 0 ' + size + ' ' + size
        });

        svg.setAttribute('xmlns', this.NAMESPACE);

        const fontSize = this.getCommonFontSize(layout);

        for (const rectangle of layout.values()) {
            const marker = rectangle.marker;

            const x = rectangle.x * size;
            const y = rectangle.y * size;
            const width = rectangle.width * size;
            const height = rectangle.height * size;

            const group = this.element('g', {
                id: marker.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
                'data-template-name': marker.name,
                'data-marker-type': marker.type
            });

            const stroke = Math.min(1.5, width / 10, height / 10);

            const border = this.element('rect', {
                x: x + stroke / 2,
                y: y + stroke / 2,
                width: width - stroke,
                height: height - stroke,
                fill: 'none',
                stroke: '#c76a20',
                'stroke-width': stroke
            });

            const label = this.element('text', {
                x: x + width / 2,
                y: y + height / 2,
                'font-size': fontSize,
                'font-family': 'sans-serif',
                'text-anchor': 'middle',
                'dominant-baseline': 'central',
                fill: '#c76a20'
            });

            label.textContent = marker.name;

            group.append(border, label);
            svg.append(group);
        }

        return new Blob(
            [new XMLSerializer().serializeToString(svg)],
            { type: 'image/svg+xml;charset=utf-8' }
        );
    }
}
