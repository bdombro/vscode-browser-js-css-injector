/** Type declarations for build-time static assets. */
declare module "*.html" {
  const content: string;
  export default content;
}
