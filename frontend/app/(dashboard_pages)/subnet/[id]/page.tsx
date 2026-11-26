import { redirect } from 'next/navigation';

type SubnetParams = Promise<{ id: string }>;
type PageProps = {
    params: SubnetParams;
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

export default async function SubnetRedirectPage({ params, searchParams }: PageProps) {
    const [{ id }, search] = await Promise.all([params, searchParams]);

    const searchString = new URLSearchParams();
    Object.entries(search).forEach(([key, value]) => {
        if (value !== undefined) {
            if (Array.isArray(value)) {
                value.forEach(v => searchString.append(key, v));
            } else {
                searchString.append(key, value);
            }
        }
    });

    const queryString = searchString.toString();
    const redirectUrl = `/subnets/${id}${queryString ? `?${queryString}` : ''}`;

    redirect(redirectUrl);
}
