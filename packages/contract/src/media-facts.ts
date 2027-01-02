import { z } from 'zod';

const side = z.number().positive();
/** What a picture or video is known to be before it loads, where its file tells: its width and height, and how long a video plays. */
export const mediaFactsFields = { pixels: z.tuple([side, side]).optional(), seconds: z.number().positive().optional() };
