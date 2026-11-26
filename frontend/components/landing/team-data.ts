export interface TeamMember {
    name: string;
    role: string;
    image: string;
    x: string | null;
    github: string | null;
    linkedin: string | null;
}

export const TEAM_MEMBERS: TeamMember[] = [
    {
        name: 'Cameron Fairchild',
        role: 'Co-Founder',
        image: '/team/cam-2da56378.jpg',
        x: 'https://x.com/KibibyteMe',
        github: 'https://github.com/camfairchild',
        linkedin: 'https://www.linkedin.com/in/cameron-fairchild',
    },
    {
        name: 'Joseph Jacks',
        role: 'Co-Founder',
        image: '/team/jj-44a22494.jpg',
        x: 'https://x.com/JosephJacks_',
        github: 'https://github.com/josephjacks',
        linkedin: 'https://www.linkedin.com/in/josephjacks',
    },
    {
        name: 'Benjamin Himes',
        role: 'Engineering',
        image: '/team/ben-a6478224.jpg',
        x: 'https://x.com/bd_himes',
        github: 'https://github.com/thewhaleking',
        linkedin: 'https://www.linkedin.com/in/bdhimes',
    },
    {
        name: 'Roman Chkhaidze',
        role: 'Engineering',
        image: '/team/roman-199d3f85.jpg',
        x: 'https://x.com/basfroman',
        github: 'https://github.com/basfroman',
        linkedin: 'https://www.linkedin.com/in/basfroman',
    },
    {
        name: 'Ibraheem Nadeem',
        role: 'Engineering',
        image: '/team/abe-94939723.jpg',
        x: 'https://x.com/IbraheemMNadeem',
        github: 'https://github.com/ibraheem-abe',
        linkedin: 'https://www.linkedin.com/in/ibraheem-nadeem',
    },
    {
        name: 'Elliot Brooker',
        role: 'Engineering',
        image: '/team/elliot-9d915c11.jpg',
        x: 'https://x.com/eleusys7',
        github: 'https://github.com/elbro',
        linkedin: 'https://www.linkedin.com/in/elbro',
    },
    {
        name: 'Dera Okeke',
        role: 'Tech Documentation',
        image: '/team/dera.jpg',
        x: null,
        github: 'https://github.com/chideraao',
        linkedin: 'https://www.linkedin.com/in/dera-okeke/',
    },
    {
        name: 'Clément Blaise',
        role: 'Infrastructure',
        image: '/team/echo-9535c0c5.jpg',
        x: null,
        github: 'https://github.com/clementblaise',
        linkedin: 'https://www.linkedin.com/in/clément-blaise-17ba35125',
    },
    {
        name: 'Maciej Kula',
        role: 'Education',
        image: '/team/maciej-ad6ccfbd.jpg',
        x: 'https://x.com/mcjkula',
        github: 'https://github.com/mcjkula',
        linkedin: 'https://www.linkedin.com/in/mcjkula',
    },
];
