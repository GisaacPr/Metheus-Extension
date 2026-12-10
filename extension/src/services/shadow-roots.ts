export const shadowRootHosts: Element[] = [];

const nodes: Node[] = [];
const iterationLimit = 100;
// Once a full pass finishes, wait before walking the DOM again (late web components still get found).
const rescanIntervalMs = 1000;
let lastPassFinishedAt = 0;

const garbageCollect = () => {
    let i = 0;

    while (i < shadowRootHosts.length) {
        const host = shadowRootHosts[i];

        if (!document.contains(host) || !host.shadowRoot) {
            shadowRootHosts.splice(i, 1);
        } else {
            ++i;
        }
    }
};

export const incrementallyFindShadowRoots = () => {
    garbageCollect();

    if (nodes.length === 0) {
        if (Date.now() - lastPassFinishedAt < rescanIntervalMs) {
            return;
        }

        nodes.push(document);
    }

    let iteration = 0;

    while (nodes.length > 0 && ++iteration < iterationLimit) {
        const node = nodes.pop();

        if (!node) {
            continue;
        }

        const shadowRoot = (node as Element).shadowRoot;

        if (shadowRoot) {
            if (!shadowRootHosts.includes(node as Element)) {
                shadowRootHosts.push(node as Element);
            }

            // A shadow root can contain more hosts: walk into it as well.
            nodes.push(shadowRoot);
        }

        for (const child of node.childNodes) {
            nodes.push(child);
        }
    }

    if (nodes.length === 0) {
        lastPassFinishedAt = Date.now();
    }
};

/** Test helper: forget the traversal state. */
export const resetShadowRootSearch = () => {
    shadowRootHosts.length = 0;
    nodes.length = 0;
    lastPassFinishedAt = 0;
};
