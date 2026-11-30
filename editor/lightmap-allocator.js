export class LightmapAllocator {
    constructor(size, padding) {
        this.size = size;
        this.padding = padding;
        this.pages = [];
    }

    createPage() {
        const page = {
            index: this.pages.length,
            placements: [],
            free: [{
                x: 0,
                y: 0,
                width: this.size,
                height: this.size
            }],
            texture: null
        };

        this.pages.push(page);

        return page;
    }

    intersects(a, b) {
        return (
            a.x < b.x + b.width &&
            a.x + a.width > b.x &&
            a.y < b.y + b.height &&
            a.y + a.height > b.y
        );
    }

    contains(a, b) {
        return (
            a.x <= b.x &&
            a.y <= b.y &&
            a.x + a.width >= b.x + b.width &&
            a.y + a.height >= b.y + b.height
        );
    }

    splitFreeRectangles(page, used) {
        const next = [];

        for (const rect of page.free) {
            if (!this.intersects(rect, used)) {
                next.push(rect);
                continue;
            }

            if (used.x > rect.x) {
                next.push({
                    x: rect.x,
                    y: rect.y,
                    width: used.x - rect.x,
                    height: rect.height
                });
            }

            if (used.x + used.width < rect.x + rect.width) {
                next.push({
                    x: used.x + used.width,
                    y: rect.y,
                    width: rect.x + rect.width - used.x - used.width,
                    height: rect.height
                });
            }

            if (used.y > rect.y) {
                next.push({
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: used.y - rect.y
                });
            }

            if (used.y + used.height < rect.y + rect.height) {
                next.push({
                    x: rect.x,
                    y: used.y + used.height,
                    width: rect.width,
                    height: rect.y + rect.height - used.y - used.height
                });
            }
        }

        page.free = next.filter((rect, i) => {
            if (rect.width <= 0 || rect.height <= 0) {
                return false;
            }

            return !next.some((other, j) => {
                if (i === j) return false;
                if (!this.contains(other, rect)) return false;

                return !this.contains(rect, other) || j < i;
            });
        });
    }

    findPosition(page, size) {
        let best = null;

        for (const rect of page.free) {
            if (rect.width < size || rect.height < size) {
                continue;
            }

            const remainingWidth = rect.width - size;
            const remainingHeight = rect.height - size;

            const shortSide = Math.min(
                remainingWidth,
                remainingHeight
            );

            const longSide = Math.max(
                remainingWidth,
                remainingHeight
            );

            if (
                !best ||
                shortSide < best.shortSide ||
                (
                    shortSide === best.shortSide &&
                    longSide < best.longSide
                )
            ) {
                best = {
                    x: rect.x,
                    y: rect.y,
                    width: size,
                    height: size,
                    shortSide,
                    longSide
                };
            }
        }

        return best;
    }

    allocate(entry) {
        const size = entry.size;
        const reservedSize = size + this.padding * 2;

        if (reservedSize > this.size) {
            throw new Error(
                `Module ${entry.module.id} exceeds lightmap page size`
            );
        }

        let page = null;
        let position = null;

        for (const candidate of this.pages) {
            const available = this.findPosition(
                candidate,
                reservedSize
            );

            if (available) {
                page = candidate;
                position = available;
                break;
            }
        }

        if (!page) {
            page = this.createPage();
            position = this.findPosition(page, reservedSize);
        }

        if (!position) {
            throw new Error('Unable to allocate lightmap region');
        }

        this.splitFreeRectangles(page, position);

        const placement = {
            ...entry,
            page: page.index,

            x: position.x + this.padding,
            y: position.y + this.padding,

            scale: [
                size / this.size,
                size / this.size
            ],

            offset: [
                (position.x + this.padding) / this.size,
                (position.y + this.padding) / this.size
            ]
        };

        page.placements.push(placement);

        return placement;
    }

    pack(entries) {
        const sorted = [...entries].sort(
            (a, b) => b.size - a.size
        );

        const placements = new Map();

        for (const entry of sorted) {
            placements.set(
                entry.instance,
                this.allocate(entry)
            );
        }

        return {
            pages: this.pages,
            placements
        };
    }
}
