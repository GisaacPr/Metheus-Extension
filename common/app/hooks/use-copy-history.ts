import { useEffect, useCallback, useState } from 'react';
import { CopyHistoryItem } from '@metheus/common';
import { CopyHistoryRepository } from '@metheus/common/copy-history';

export const useCopyHistory = (miningHistoryStorageLimit: number, copyHistoryRepository: CopyHistoryRepository) => {
    const [copyHistoryItems, setCopyHistoryItems] = useState<CopyHistoryItem[]>([]);
    const updateCopyHistoryItems = useCallback((items: CopyHistoryItem[]) => {
        setCopyHistoryItems((existing: CopyHistoryItem[]) => {
            const newItems = [...existing];

            for (const item of items) {
                if (existing.find((i) => i.id === item.id) === undefined) {
                    newItems.push(item);
                }
            }

            return newItems;
        });
    }, []);

    const refreshCopyHistory = useCallback(async () => {
        updateCopyHistoryItems(await copyHistoryRepository.fetch(miningHistoryStorageLimit));
    }, [miningHistoryStorageLimit, updateCopyHistoryItems, copyHistoryRepository]);

    useEffect(() => {
        return copyHistoryRepository.liveFetch(miningHistoryStorageLimit, updateCopyHistoryItems);
    }, [copyHistoryRepository, miningHistoryStorageLimit, updateCopyHistoryItems]);

    const deleteCopyHistoryItem = useCallback(
        async (item: CopyHistoryItem) => {
            // Persist first: if the repository fails the item stays visible instead of vanishing until reload.
            await copyHistoryRepository.delete(item.id);
            setCopyHistoryItems((items) => items.filter((i) => i.id !== item.id));
        },
        [copyHistoryRepository]
    );

    const saveCopyHistoryItem = useCallback(
        async (item: CopyHistoryItem) => {
            setCopyHistoryItems((items) => [...items, item]);

            try {
                await copyHistoryRepository.save(item);
            } catch (e) {
                // Roll back the optimistic entry: it would disappear on reload anyway.
                setCopyHistoryItems((items) => items.filter((i) => i.id !== item.id));
                throw e;
            }
        },
        [copyHistoryRepository]
    );

    const deleteAllCopyHistoryItems = useCallback(async () => {
        await copyHistoryRepository.clear();
        setCopyHistoryItems([]);
    }, [copyHistoryRepository]);

    return {
        copyHistoryItems,
        refreshCopyHistory,
        deleteCopyHistoryItem,
        deleteAllCopyHistoryItems,
        saveCopyHistoryItem,
    };
};
