import { hydrateRoot } from "react-dom/client"
import { GalleryApplication } from "@/components/gallery"

/**
 * The script of the pattern gallery, built only with DASHBOARD_GALLERY=1 and
 * served by the page bench: the shared components in the real shell, signed
 * in against the bench's data. Hydrated like the application, see ../main.tsx.
 */
const root = document.getElementById("root")
if (root !== null) hydrateRoot(root, <GalleryApplication />)
