import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface SubnetAccountToggleProps {
    id: string;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
}

export function SubnetAccountToggle({ id, checked, onCheckedChange }: SubnetAccountToggleProps) {
    return (
        <div className="flex items-center gap-2">
            <Label
                htmlFor={id}
                className="text-muted-foreground cursor-pointer text-xs font-normal"
                title="Transfers to and from subnet protocol accounts"
            >
                Show subnet accounts
            </Label>
            <Switch
                id={id}
                checked={checked}
                onCheckedChange={onCheckedChange}
                aria-label="Show subnet account transfers"
            />
        </div>
    );
}
