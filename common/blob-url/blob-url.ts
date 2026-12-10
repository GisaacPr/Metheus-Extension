const blobUrls: { [key: string]: boolean } = {};

export const createBlobUrl = (file: File) => {
    const blobUrl = URL.createObjectURL(file);
    blobUrls[blobUrl] = true;
    return blobUrl;
};

export const isActiveBlobUrl = (blobUrl: string) => {
    return blobUrl in blobUrls;
};
