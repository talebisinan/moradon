/** How `moradon dev` tells the program that it starts. */
export const DEVELOPING_VARIABLE = "MORADON_DEV";

/** Whether `moradon dev` runs this, on the machine of whoever writes the app. */
export const isDeveloping = () => process.env[DEVELOPING_VARIABLE] === "1";
