/** The application's visit owns the agent view (`?agent=1`: an agent checking the screen). */
export const isAgentView = () => new URL(window.location.href).searchParams.has("agent");
