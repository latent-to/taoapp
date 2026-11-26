import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtrinsicStatusIcon } from '../ExtrinsicStatusIcon';

afterEach(cleanup);

describe('ExtrinsicStatusIcon', () => {
    it('shows success for true', () => {
        render(<ExtrinsicStatusIcon success={true} />);
        expect(screen.getByText('Success')).toBeTruthy();
        expect(screen.getByTitle('Extrinsic succeeded')).toBeTruthy();
    });

    it('shows failed for false', () => {
        render(<ExtrinsicStatusIcon success={false} />);
        expect(screen.getByText('Failed')).toBeTruthy();
        expect(screen.getByTitle('Extrinsic failed')).toBeTruthy();
    });

    it.each([null, undefined])('shows unknown, not failed, for %s', success => {
        render(<ExtrinsicStatusIcon success={success} />);
        expect(screen.getByTitle('Execution status unknown')).toBeTruthy();
        expect(screen.queryByText('Failed')).toBeNull();
        expect(screen.queryByText('Success')).toBeNull();
    });
});
