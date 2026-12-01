import { BakeMaterialPolicy } from './bake-material-policy.js';

export class LightmapCoverage {
    static DARK_THRESHOLD = 8;
    static COVERAGE_EPSILON = 0.00001;
    static UV_EPSILON = 0.000000000001;

    static SAMPLE_WEIGHTS = [
        [1 / 3, 1 / 3, 1 / 3],
        [0.8, 0.1, 0.1],
        [0.1, 0.8, 0.1],
        [0.1, 0.1, 0.8],
        [0.45, 0.45, 0.1],
        [0.45, 0.1, 0.45],
        [0.1, 0.45, 0.45]
    ];

    static SRGB_TO_LINEAR = Float32Array.from(
        { length: 256 },
        (_, index) => {
            const value = index / 255;

            return value <= 0.04045
                ? value / 12.92
                : ((value + 0.055) / 1.055) ** 2.4;
        }
    );

    static encodeSRGB(value) {
        const linear = Math.max(
            0,
            Math.min(1, value)
        );

        const encoded = linear <= 0.0031308
            ? linear * 12.92
            : 1.055 * linear ** (1 / 2.4) - 0.055;

        return Math.round(encoded * 255);
    }

    static resolve(pixels, size, factor) {
        if (factor === 1) return pixels;

        const sourceSize = size * factor;

        if (
            pixels.length !==
            sourceSize * sourceSize * 4
        ) {
            throw new Error(
                'Invalid supersampled lightmap dimensions'
            );
        }

        const output = new Uint8Array(
            size * size * 4
        );

        const lookup = this.SRGB_TO_LINEAR;

        // Average covered samples in linear color space.

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                let intensity = 0;
                let coverage = 0;

                for (let sy = 0; sy < factor; sy++) {
                    const row =
                        (y * factor + sy) * sourceSize;

                    for (let sx = 0; sx < factor; sx++) {
                        const offset = (
                            row +
                            x * factor +
                            sx
                        ) * 4;

                        const alpha =
                            pixels[offset + 3] / 255;

                        if (alpha === 0) continue;

                        intensity +=
                            lookup[pixels[offset]] * alpha;

                        coverage += alpha;
                    }
                }

                if (coverage === 0) continue;

                const value = this.encodeSRGB(
                    intensity / coverage
                );

                const offset =
                    (y * size + x) * 4;

                output[offset] = value;
                output[offset + 1] = value;
                output[offset + 2] = value;
                output[offset + 3] = 255;
            }
        }

        return output;
    }

    static sample(pixels, size, u, v) {
        const x = u * size - 0.5;
        const y = v * size - 0.5;

        const x0 = Math.floor(x);
        const y0 = Math.floor(y);

        const fx = x - x0;
        const fy = y - y0;

        let coverage = 0;
        let intensity = 0;

        // Reproduce bilinear lightmap sampling.

        for (let dy = 0; dy < 2; dy++) {
            const py = Math.max(
                0,
                Math.min(size - 1, y0 + dy)
            );

            const wy = dy === 0
                ? 1 - fy
                : fy;

            for (let dx = 0; dx < 2; dx++) {
                const px = Math.max(
                    0,
                    Math.min(size - 1, x0 + dx)
                );

                const wx = dx === 0
                    ? 1 - fx
                    : fx;

                const weight = wx * wy;

                if (weight <= this.COVERAGE_EPSILON) {
                    continue;
                }

                const offset =
                    (py * size + px) * 4;

                const alpha =
                    pixels[offset + 3] / 255;

                coverage += alpha * weight;

                intensity +=
                    pixels[offset] * alpha * weight;
            }
        }

        return {
            covered:
                coverage >= 1 - this.COVERAGE_EPSILON,

            value: coverage > 0
                ? intensity / coverage
                : 0
        };
    }

    static createRecord(placement, part) {
        return {
            asset: placement.module.id,
            material: part.material.name,

            excludedAO:
                !BakeMaterialPolicy.usesAO(part.material),

            excludedShadows:
                !BakeMaterialPolicy.usesShadows(part.material),

            triangles: 0,
            degenerateTriangles: 0,
            invalidTriangles: 0,

            samples: 0,
            uncoveredSamples: 0,
            darkSamples: 0,

            minimumValue: Infinity
        };
    }

    static inspectPart(
        placement,
        part,
        pixels,
        size,
        record
    ) {
        const geometry = part.geometry;
        const uv = geometry.getAttribute('uv1');
        const index = geometry.index;

        if (!uv) {
            record.invalidTriangles++;
            return;
        }

        const count = index?.count ?? uv.count;

        const scaleX = placement.scale[0];
        const scaleY = placement.scale[1];

        const offsetX = placement.offset[0];
        const offsetY = placement.offset[1];

        const expectAmbient =
            record.excludedAO &&
            record.excludedShadows;

        for (let i = 0; i + 2 < count; i += 3) {
            const a = index ? index.getX(i) : i;
            const b = index ? index.getX(i + 1) : i + 1;
            const c = index ? index.getX(i + 2) : i + 2;

            const au = uv.getX(a);
            const av = uv.getY(a);

            const bu = uv.getX(b);
            const bv = uv.getY(b);

            const cu = uv.getX(c);
            const cv = uv.getY(c);

            record.triangles++;

            const coordinates = [
                au, av,
                bu, bv,
                cu, cv
            ];

            if (!coordinates.every(value =>
                Number.isFinite(value) &&
                value >= -this.COVERAGE_EPSILON &&
                value <= 1 + this.COVERAGE_EPSILON
            )) {
                record.invalidTriangles++;
                continue;
            }

            const area = Math.abs(
                (bu - au) * (cv - av) -
                (bv - av) * (cu - au)
            ) * 0.5;

            if (area <= this.UV_EPSILON) {
                record.degenerateTriangles++;
            }

            for (const [wa, wb, wc] of this.SAMPLE_WEIGHTS) {
                const u = (
                    au * wa +
                    bu * wb +
                    cu * wc
                ) * scaleX + offsetX;

                const v = (
                    av * wa +
                    bv * wb +
                    cv * wc
                ) * scaleY + offsetY;

                const sample = this.sample(
                    pixels,
                    size,
                    u,
                    v
                );

                record.samples++;

                if (!sample.covered) {
                    record.uncoveredSamples++;
                    continue;
                }

                record.minimumValue = Math.min(
                    record.minimumValue,
                    sample.value
                );

                // Materials without AO or shadows should still
                // receive the museum's ambient illumination.

                if (
                    expectAmbient &&
                    sample.value <= this.DARK_THRESHOLD
                ) {
                    record.darkSamples++;
                }
            }
        }
    }

    static inspect(page, pixels, size) {
        const records = new Map();

        for (const placement of page.placements) {
            for (const part of placement.module.parts) {
                if (!part.lightmapped) continue;

                const key = [
                    placement.module.id,
                    part.material.name
                ].join('/');

                if (!records.has(key)) {
                    records.set(
                        key,
                        this.createRecord(
                            placement,
                            part
                        )
                    );
                }

                this.inspectPart(
                    placement,
                    part,
                    pixels,
                    size,
                    records.get(key)
                );
            }
        }

        const rows = [...records.values()];

        let uncoveredSamples = 0;
        let darkSamples = 0;
        let degenerateTriangles = 0;
        let invalidTriangles = 0;

        for (const row of rows) {
            uncoveredSamples += row.uncoveredSamples;
            darkSamples += row.darkSamples;

            degenerateTriangles += row.degenerateTriangles;
            invalidTriangles += row.invalidTriangles;

            row.minimumValue = Number.isFinite(
                row.minimumValue
            )
                ? Math.round(row.minimumValue * 100) / 100
                : null;
        }

        return {
            rows,

            uncoveredSamples,
            darkSamples,
            degenerateTriangles,
            invalidTriangles,

            needsRetry:
                uncoveredSamples > 0 ||
                darkSamples > 0
        };
    }

    static report(page, factor, result) {
        console.info('[Museum] Lightmap coverage', {
            page: page.index + 1,
            supersampling: factor,
            uncoveredSamples: result.uncoveredSamples,
            darkSamples: result.darkSamples,
            degenerateTriangles: result.degenerateTriangles,
            invalidTriangles: result.invalidTriangles
        });

        const details = result.rows.filter(row =>
            row.excludedAO ||
            row.excludedShadows ||
            row.uncoveredSamples > 0 ||
            row.darkSamples > 0 ||
            row.degenerateTriangles > 0 ||
            row.invalidTriangles > 0
        );

        if (details.length) {
            console.table(details);
        }
    }
}
