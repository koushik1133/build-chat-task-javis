import { FileUploader } from "@/components/file-uploader";
import { PageContainer } from "@/components/page-container";

export default function FilesPage() {
  return (
    <PageContainer
      title="Files"
      description="Price lists, policies and notes. The AI chat reads them when it answers you."
      tooltip="The AI reads these documents and uses them to answer your questions more accurately."
    >
      <FileUploader />
    </PageContainer>
  );
}
