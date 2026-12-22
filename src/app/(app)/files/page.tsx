import { FileUploader } from "@/components/file-uploader";
import { PageContainer } from "@/components/page-container";

export default function FilesPage() {
  return (
    <PageContainer
      title="Files"
      description="Upload price lists, policies and notes. The AI chat reads them when it answers you."
      tooltip="Upload documents here. The AI reads them and uses the content to answer your questions more accurately."
    >
      <FileUploader />
    </PageContainer>
  );
}
