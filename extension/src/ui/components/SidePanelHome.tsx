import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { ChromeExtension } from '@metheus/common/app';
import { useTranslation } from 'react-i18next';
import CenteredGridItem from './CenteredGridItem';
import CenteredGridContainer from './CenteredGridContainer';
import LoadSubtitlesIcon from '@metheus/common/components/LoadSubtitlesIcon';
import HistoryIcon from '@mui/icons-material/History';
import ButtonGroup from '@mui/material/ButtonGroup';

interface Props {
    extension: ChromeExtension;
    videoElementCount: number;
    onLoadSubtitles: () => void;
    onShowMiningHistory: () => void;
}

const VideoElementInfoText = () => {
    const { t } = useTranslation();
    return (
        <Box p={3}>
            <Typography variant="h6">{t('landing.videoElementsDetected')}</Typography>
        </Box>
    );
};

const SidePanelHome = ({ videoElementCount, onLoadSubtitles, onShowMiningHistory }: Props) => {
    const { t } = useTranslation();

    if (videoElementCount === 0) {
        // Nothing to load subtitles onto: say what to do instead of showing a disabled button glued to the history one.
        return (
            <CenteredGridContainer direction="column">
                <CenteredGridItem>
                    <Box px={3} pt={3} pb={2}>
                        <Typography variant="h6" gutterBottom>
                            {t('landing.noVideoElementsDetected')}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                            {t('landing.noVideoElementsHint')}
                        </Typography>
                    </Box>
                </CenteredGridItem>
                <CenteredGridItem>
                    <Button
                        variant="outlined"
                        color="primary"
                        startIcon={<HistoryIcon />}
                        onClick={onShowMiningHistory}
                    >
                        {t('bar.miningHistory')}
                    </Button>
                </CenteredGridItem>
            </CenteredGridContainer>
        );
    }

    return (
        <CenteredGridContainer direction="column">
            <CenteredGridItem>
                <VideoElementInfoText />
            </CenteredGridItem>
            <CenteredGridItem>
                <ButtonGroup variant="contained" color="primary" orientation="vertical">
                    <Button startIcon={<LoadSubtitlesIcon />} onClick={onLoadSubtitles}>
                        {t('action.loadSubtitles')}
                    </Button>
                    <Button startIcon={<HistoryIcon />} onClick={onShowMiningHistory}>
                        {t('bar.miningHistory')}
                    </Button>
                </ButtonGroup>
            </CenteredGridItem>
        </CenteredGridContainer>
    );
};

export default SidePanelHome;
