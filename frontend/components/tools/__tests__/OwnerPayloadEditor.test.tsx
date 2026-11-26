import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { emptyDraft, type OwnerPayloadDraft } from '@/lib/subnet-identity/draft';
import { OwnerPayloadEditor } from '../OwnerPayloadEditor';

function renderEditor(draft: OwnerPayloadDraft, key = 0) {
    return render(
        <OwnerPayloadEditor
            key={key}
            draft={draft}
            onChange={vi.fn()}
            issues={{}}
            encoded={null}
            encoding={false}
            draftEmpty={false}
        />
    );
}

function draftWithCategory(category: string): OwnerPayloadDraft {
    return { ...emptyDraft(), category };
}

const customField = () => screen.queryByLabelText('Custom category');

describe('OwnerPayloadEditor category mode', () => {
    it('opens in custom mode for a non-preset category', () => {
        renderEditor(draftWithCategory('DeSci'));
        expect(customField()).not.toBeNull();
        expect(customField()).toHaveValue('DeSci');
    });

    it('hides the custom field for a preset or empty category', () => {
        const { rerender } = renderEditor(draftWithCategory('agents'));
        expect(customField()).toBeNull();
        rerender(
            <OwnerPayloadEditor
                key={0}
                draft={draftWithCategory('')}
                onChange={vi.fn()}
                issues={{}}
                encoded={null}
                encoding={false}
                draftEmpty
            />
        );
        expect(customField()).toBeNull();
    });

    it('leaves custom mode when the parent remounts it with a preset draft', () => {
        const { rerender } = renderEditor(draftWithCategory('DeSci'));
        expect(customField()).not.toBeNull();
        // A new `key` is how SubnetIdentityTool signals a draft replaced from
        // outside (subnet switch, chain load, reload).
        rerender(
            <OwnerPayloadEditor
                key={1}
                draft={draftWithCategory('agents')}
                onChange={vi.fn()}
                issues={{}}
                encoded={null}
                encoding={false}
                draftEmpty={false}
            />
        );
        expect(customField()).toBeNull();
    });
});
